import type { PayslipSummary } from '@hrm/shared-types';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Card, Text } from '@/components/primitives';
import { Banner, ListRow, QueryState, Screen } from '@/components/ui';
import { useSensitiveScreen } from '@/features/security/app-lock';
import { api, errorMessage } from '@/lib/api';
import { inr, monthName } from '@/lib/format';
import { useOnline } from '@/lib/offline';

/** Finalized payslips (never cached on the phone; screenshots blocked). */
export function PayslipsScreen() {
  useSensitiveScreen();
  const router = useRouter();
  const online = useOnline();
  const list = useQuery({
    queryKey: ['pay', 'payslips'],
    queryFn: () => api.get<PayslipSummary[]>('/me/payslips'),
  });
  return (
    <Screen title="Payslips" refreshing={list.isRefetching} onRefresh={() => void list.refetch()}>
      {!online && !list.data ? (
        <Banner tone="warning">Payslips are not stored on this phone. Connect to see them.</Banner>
      ) : null}
      <QueryState
        pending={list.isPending && online}
        error={list.error ? errorMessage(list.error) : null}
        errorTitle="Could not load your payslips"
        onRetry={() => void list.refetch()}
      />
      {list.data?.length === 0 ? <Text muted>No payslips yet.</Text> : null}
      {list.data?.length ? (
        <Card>
          {list.data.map((p) => (
            <ListRow
              key={p.resultId}
              title={monthName(p.year, p.month)}
              subtitle={p.company}
              trailing={inr(p.netPay)}
              accessibilityLabel={`${monthName(p.year, p.month)}, net pay ${inr(p.netPay)}`}
              onPress={() => {
                router.push({ pathname: '/payslips/[id]', params: { id: p.resultId } });
              }}
            />
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}
