import type { ExpenseClaimDetails } from '@hrm/shared-types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, Field, QueryState, Screen } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { inr } from '@/lib/format';
import { useOnline } from '@/lib/offline';
import { attachReceipt, CLAIM_STATUS, CLAIMS } from './expenses-api';

/** A claim: items, receipts (camera or photos), policy issues, submit and cancel. */
export function ClaimScreen({ id }: { id: string }) {
  const online = useOnline();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const claim = useQuery({
    queryKey: ['expenses', 'claim', id],
    queryFn: () => api.get<ExpenseClaimDetails>(`/expense-claims/${id}`),
  });
  const c = claim.data;

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      await claim.refetch();
      await queryClient.invalidateQueries({ queryKey: CLAIMS });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const blocking = c?.issues.filter((i) => i.severity === 'BLOCK') ?? [];
  return (
    <Screen
      title={c?.title ?? 'Claim'}
      refreshing={claim.isRefetching}
      onRefresh={() => void claim.refetch()}
    >
      <QueryState
        pending={claim.isPending && online}
        error={
          claim.error
            ? errorMessage(claim.error)
            : !online && !c
              ? 'Connect to open this claim.'
              : null
        }
        errorTitle="Could not load the claim"
        onRetry={() => void claim.refetch()}
      />
      {c ? (
        <>
          <Card>
            <Field label="Status" value={CLAIM_STATUS[c.status]} />
            <Field label="Claimed" value={inr(c.totalClaimed)} />
            {c.totalApproved ? <Field label="Approved" value={inr(c.totalApproved)} /> : null}
            {c.decisionNote ? <Field label="Note" value={c.decisionNote} /> : null}
          </Card>
          {c.issues.map((i) => (
            <Banner
              key={`${String(i.item)}-${i.code}`}
              tone={i.severity === 'BLOCK' ? 'destructive' : 'warning'}
            >
              {`Item ${String(i.item + 1)}: ${i.message}`}
            </Banner>
          ))}
          {c.items.map((item, n) => (
            <Card key={item.id}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                <Text variant="label" style={{ flex: 1 }}>
                  {String(n + 1)}. {item.description}
                </Text>
                <Text variant="label">{inr(item.amount)}</Text>
              </View>
              <Text muted>
                {item.category.name} · {item.date}
                {item.merchant ? ` · ${item.merchant}` : ''}
              </Text>
              <Text variant="caption" muted>
                {item.receipt ? `Receipt: ${item.receipt.fileName}` : 'No receipt yet'}
              </Text>
              {c.can.edit ? (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Button
                      label={item.receipt ? 'Retake receipt' : 'Photograph receipt'}
                      variant="outline"
                      disabled={!online || busy !== null}
                      loading={busy === `cam-${item.id}`}
                      onPress={() =>
                        void act(`cam-${item.id}`, () => attachReceipt(c.id, item.id, 'camera'))
                      }
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Button
                      label="Choose photo"
                      variant="outline"
                      disabled={!online || busy !== null}
                      loading={busy === `lib-${item.id}`}
                      onPress={() =>
                        void act(`lib-${item.id}`, () => attachReceipt(c.id, item.id, 'library'))
                      }
                    />
                  </View>
                </View>
              ) : null}
            </Card>
          ))}
          {error ? <Banner tone="destructive">{error}</Banner> : null}
          {c.can.submit ? (
            <Button
              label="Submit for approval"
              disabled={!online || blocking.length > 0 || busy !== null}
              loading={busy === 'submit'}
              onPress={() => void act('submit', () => api.post(`/expense-claims/${c.id}/submit`))}
            />
          ) : null}
          {c.can.cancel ? (
            <Button
              label="Cancel claim"
              variant="outline"
              disabled={!online || busy !== null}
              loading={busy === 'cancel'}
              onPress={() => void act('cancel', () => api.post(`/expense-claims/${c.id}/cancel`))}
            />
          ) : null}
          {c.events.length ? (
            <Card>
              <Text variant="heading">History</Text>
              {c.events.map((e, i) => (
                <Text key={`${e.at}-${String(i)}`} muted>
                  {new Date(e.at).toLocaleDateString()} · {CLAIM_STATUS[e.toStatus]}
                  {e.actor ? ` · ${e.actor}` : ''}
                  {e.note ? ` — ${e.note}` : ''}
                </Text>
              ))}
            </Card>
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}
