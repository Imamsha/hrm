import type { HealthReport } from '@hrm/shared-types';
import { useQuery } from '@tanstack/react-query';
import { StyleSheet, View } from 'react-native';
import { Button, Card, StatusPill, Text } from '@/components/primitives';
import { Screen } from '@/components/ui';
import { api, apiBaseUrl, errorMessage } from '@/lib/api';

const labels: Record<keyof HealthReport['checks'], string> = {
  database: 'PostgreSQL',
  redis: 'Redis',
  queue: 'Job queue',
  storage: 'Object storage',
};

export function HealthScreen() {
  const { data, error, isPending, isRefetching, refetch } = useQuery({
    queryKey: ['health', 'report'],
    queryFn: ({ signal }) => api.health.report(signal),
    refetchInterval: 30_000,
  });

  return (
    <Screen title="System status" refreshing={isRefetching} onRefresh={() => void refetch()}>
      <Text muted>Live health of the HRM API and its dependencies.</Text>

      {isPending ? (
        <Card>
          <Text muted>Checking API…</Text>
        </Card>
      ) : error ? (
        <Card>
          <Text variant="heading">API unreachable</Text>
          <Text muted>{errorMessage(error)}</Text>
          <Button label="Try again" onPress={() => void refetch()} />
        </Card>
      ) : (
        <>
          <Card>
            <View style={styles.row}>
              <Text variant="heading">Overall</Text>
              <StatusPill
                tone={data.status === 'ok' ? 'success' : 'destructive'}
                label={data.status === 'ok' ? 'Operational' : 'Degraded'}
              />
            </View>
            <Text variant="caption" muted>
              v{data.version} · {data.environment}
            </Text>
          </Card>
          <Card>
            {(Object.keys(labels) as (keyof HealthReport['checks'])[]).map((key) => {
              const check = data.checks[key];
              return (
                <View key={key} style={styles.row} testID={`dependency-${key}`}>
                  <Text variant="label">{labels[key]}</Text>
                  <View style={styles.right}>
                    <Text variant="caption" muted>
                      {check.latencyMs} ms
                    </Text>
                    <StatusPill
                      tone={check.status === 'up' ? 'success' : 'destructive'}
                      label={check.status === 'up' ? 'Up' : 'Down'}
                    />
                  </View>
                </View>
              );
            })}
          </Card>
        </>
      )}
      <Text variant="caption" muted>
        {apiBaseUrl}
      </Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    minHeight: 28,
  },
  right: { flexDirection: 'row', alignItems: 'center', gap: 12 },
});
