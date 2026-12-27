import type { EmployeeDetails } from '@hrm/shared-types';
import { ApiClientError } from '@hrm/api-client';
import { useQuery } from '@tanstack/react-query';
import { StyleSheet, View } from 'react-native';
import { Button, Card, Text } from '@/components/primitives';
import { QueryState, Screen } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

function Row({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <View style={styles.row}>
      <Text variant="caption" muted>
        {label}
      </Text>
      <Text>{value ?? '—'}</Text>
    </View>
  );
}

/** Read-only self-service profile; changes are requested through the web app. */
export function MyProfileScreen() {
  const { data, error, isPending, isRefetching, refetch } = useQuery({
    queryKey: ['me', 'employee'],
    queryFn: () => api.get<EmployeeDetails>('/me/employee'),
  });
  const notLinked = error instanceof ApiClientError && error.status === 404;

  return (
    <Screen title="My profile" refreshing={isRefetching} onRefresh={() => void refetch()}>
      {isPending ? (
        <QueryState pending error={null} errorTitle="" />
      ) : notLinked ? (
        <Card>
          <Text variant="heading">No employee record</Text>
          <Text muted>Your account is not linked to an employee record yet. Contact HR.</Text>
        </Card>
      ) : error ? (
        <Card>
          <Text variant="heading">Could not load your profile</Text>
          <Text muted>{errorMessage(error)}</Text>
          <Button label="Try again" variant="outline" onPress={() => void refetch()} />
        </Card>
      ) : (
        <>
          <Card>
            <Text variant="heading">{data.displayName}</Text>
            <Text muted>{data.employeeNumber}</Text>
          </Card>
          <Card>
            <Row label="Designation" value={data.job?.designation?.name} />
            <Row label="Department" value={data.job?.department?.name} />
            <Row label="Company" value={data.job?.company.name} />
            <Row label="Reporting manager" value={data.job?.manager?.displayName} />
            <Row label="Date of joining" value={data.dateOfJoining} />
          </Card>
          <Card>
            <Row label="Work e-mail" value={data.workEmail} />
            <Row label="Work phone" value={data.workPhone} />
            <Row label="Personal phone" value={data.personal?.personalPhone} />
          </Card>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { gap: 2 },
});
