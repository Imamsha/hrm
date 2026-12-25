import { useRouter } from 'expo-router';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, ListRow, QueryState, Screen } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { inr } from '@/lib/format';
import { useOnline } from '@/lib/offline';
import { CLAIM_STATUS, useMyClaims } from './expenses-api';

/** My expense claims (the list is readable offline). */
export function ClaimsScreen() {
  const router = useRouter();
  const online = useOnline();
  const claims = useMyClaims();
  return (
    <Screen
      title="Expenses"
      refreshing={claims.isRefetching}
      onRefresh={() => void claims.refetch()}
    >
      {!online ? <Banner tone="warning">You are offline. Claims may be out of date.</Banner> : null}
      <Button
        label="New claim"
        disabled={!online}
        onPress={() => {
          router.push('/expenses/new');
        }}
      />
      <QueryState
        pending={claims.isPending && online}
        error={claims.error && !claims.data ? errorMessage(claims.error) : null}
        errorTitle="Could not load your claims"
        onRetry={() => void claims.refetch()}
      />
      {claims.data?.length === 0 ? <Text muted>No claims yet.</Text> : null}
      {claims.data?.length ? (
        <Card>
          {claims.data.map((c) => (
            <ListRow
              key={c.id}
              title={c.title}
              subtitle={`${CLAIM_STATUS[c.status]} · ${String(c.itemCount)} item${c.itemCount === 1 ? '' : 's'}`}
              trailing={inr(c.totalApproved ?? c.totalClaimed)}
              onPress={() => {
                router.push({ pathname: '/expenses/[id]', params: { id: c.id } });
              }}
            />
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}
