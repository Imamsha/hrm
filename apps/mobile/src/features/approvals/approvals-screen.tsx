import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, QueryState, Screen, TextField } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useOnline } from '@/lib/offline';
import { kindLabel, type PendingApproval, useApprovals, useDecide } from './approvals-api';

function ApprovalCard({ a }: { a: PendingApproval }) {
  const online = useOnline();
  const decide = useDecide();
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const send = (decision: 'APPROVED' | 'REJECTED') => {
    decide.mutate({ path: a.decidePath, decision, note: note.trim() || null });
  };
  return (
    <Card>
      <Text variant="caption" muted>
        {kindLabel(a.kind)} · {a.who}
      </Text>
      <Text variant="heading">{a.heading}</Text>
      {a.lines.map((l, i) => (
        <Text key={String(i)} muted={i > 0}>
          {l}
        </Text>
      ))}
      {decide.error ? <Banner tone="destructive">{errorMessage(decide.error)}</Banner> : null}
      {rejecting ? (
        <TextField
          label="Reason for rejecting"
          value={note}
          onChangeText={setNote}
          multiline
          maxLength={500}
        />
      ) : null}
      <View style={styles.actions}>
        {rejecting ? (
          <>
            <View style={{ flex: 1 }}>
              <Button
                label="Confirm reject"
                disabled={!online || !note.trim()}
                loading={decide.isPending}
                onPress={() => {
                  send('REJECTED');
                }}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                label="Back"
                variant="outline"
                onPress={() => {
                  setRejecting(false);
                }}
              />
            </View>
          </>
        ) : (
          <>
            <View style={{ flex: 1 }}>
              <Button
                label={`Approve ${a.who}`}
                disabled={!online}
                loading={decide.isPending}
                onPress={() => {
                  send('APPROVED');
                }}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                label={`Reject ${a.who}`}
                variant="outline"
                disabled={!online || decide.isPending}
                onPress={() => {
                  setRejecting(true);
                }}
              />
            </View>
          </>
        )}
      </View>
    </Card>
  );
}

/** Everything waiting for my decision: leave, corrections, claims, trips, timesheets, steps. */
export function ApprovalsScreen() {
  const online = useOnline();
  const approvals = useApprovals();
  return (
    <Screen
      title="Approvals"
      refreshing={approvals.refreshing}
      onRefresh={() => void approvals.refetch()}
    >
      {!online ? <Banner tone="warning">Decisions need a connection.</Banner> : null}
      <QueryState
        pending={approvals.pending && online}
        error={
          approvals.errors.length && !approvals.items.length
            ? errorMessage(approvals.errors[0])
            : null
        }
        errorTitle="Could not load your approvals"
        onRetry={() => void approvals.refetch()}
      />
      {approvals.errors.length && approvals.items.length ? (
        <Banner tone="warning">Some approvals could not be loaded. Pull down to try again.</Banner>
      ) : null}
      {!approvals.pending && !approvals.errors.length && !approvals.items.length ? (
        <Text muted>Nothing is waiting for you.</Text>
      ) : null}
      {approvals.items.map((a) => (
        <ApprovalCard key={a.key} a={a} />
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({ actions: { flexDirection: 'row', gap: 8 } });
