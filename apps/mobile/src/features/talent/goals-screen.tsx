import type { GoalItem } from '@hrm/shared-types';
import { goalCheckInSchema } from '@hrm/validation';
import { useState } from 'react';
import { View } from 'react-native';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, ListRow, QueryState, Screen, TextField } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useOnline } from '@/lib/offline';
import { useTheme } from '@/theme/theme';
import { pct, useCheckIn, useGoalHistory, useMyGoals } from './talent-api';

function ProgressBar({ value }: { value: string }) {
  const t = useTheme();
  const n = Math.max(0, Math.min(100, Number(value) || 0));
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: n }}
      style={{ height: 6, borderRadius: 3, backgroundColor: t.colors.muted }}
    >
      <View
        style={{
          width: `${String(n)}%`,
          height: 6,
          borderRadius: 3,
          backgroundColor: t.colors.primary,
        }}
      />
    </View>
  );
}

function CheckIn({ goal, onDone }: { goal: GoalItem; onDone: () => void }) {
  const online = useOnline();
  const checkIn = useCheckIn(goal.id);
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const measured = Boolean(goal.measure);
  return (
    <View style={{ gap: 8 }}>
      <TextField
        label={
          measured
            ? `Current value${goal.measure?.unit ? ` (${goal.measure.unit})` : ''}`
            : 'Progress (%)'
        }
        value={value}
        keyboardType="decimal-pad"
        onChangeText={setValue}
      />
      <TextField
        label="What changed"
        value={note}
        onChangeText={setNote}
        multiline
        maxLength={1000}
      />
      {problem ? <Banner tone="destructive">{problem}</Banner> : null}
      <Button
        label="Save check-in"
        disabled={!online}
        loading={checkIn.isPending}
        onPress={() => {
          const parsed = goalCheckInSchema.safeParse(
            measured ? { current: value.trim(), note } : { progress: value.trim(), note },
          );
          if (!parsed.success) {
            setProblem(parsed.error.issues[0]?.message ?? 'Check the values');
            return;
          }
          setProblem(null);
          checkIn.mutate(parsed.data, {
            onSuccess: onDone,
            onError: (e) => {
              setProblem(errorMessage(e));
            },
          });
        }}
      />
    </View>
  );
}

function GoalCard({ goal }: { goal: GoalItem }) {
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const history = useGoalHistory(open ? goal.id : null);
  return (
    <Card>
      <ListRow
        title={goal.title}
        subtitle={[
          goal.employee?.displayName,
          goal.dueOn ? `due ${goal.dueOn}` : null,
          goal.status === 'ACTIVE' ? null : goal.status.toLowerCase(),
        ]
          .filter(Boolean)
          .join(' · ')}
        trailing={pct(goal.progress)}
        accessibilityLabel={`${goal.title}, ${pct(goal.progress)}`}
        onPress={() => {
          setOpen(!open);
        }}
      />
      <ProgressBar value={goal.progress} />
      {open ? (
        <>
          {goal.description ? <Text muted>{goal.description}</Text> : null}
          {goal.measure ? (
            <Text muted>
              {goal.measure.current} of {goal.measure.target}
              {goal.measure.unit ? ` ${goal.measure.unit}` : ''} (started at {goal.measure.start})
            </Text>
          ) : null}
          {history.data?.slice(0, 5).map((h) => (
            <Text key={h.at} variant="caption" muted>
              {h.at.slice(0, 10)} · {pct(h.progress)} · {h.note}
            </Text>
          ))}
          {goal.canEdit && goal.status === 'ACTIVE' ? (
            checking ? (
              <CheckIn
                goal={goal}
                onDone={() => {
                  setChecking(false);
                }}
              />
            ) : (
              <Button
                label="Check in"
                variant="outline"
                onPress={() => {
                  setChecking(true);
                }}
              />
            )
          ) : null}
        </>
      ) : null}
    </Card>
  );
}

/** My goals with progress and check-ins. */
export function GoalsScreen() {
  const online = useOnline();
  const goals = useMyGoals();
  return (
    <Screen title="Goals" refreshing={goals.isRefetching} onRefresh={() => void goals.refetch()}>
      <QueryState
        pending={goals.isPending && online}
        error={goals.error ? errorMessage(goals.error) : null}
        errorTitle="Could not load your goals"
        onRetry={() => void goals.refetch()}
      />
      {goals.data?.length === 0 ? <Text muted>No goals yet.</Text> : null}
      {goals.data?.map((g) => (
        <GoalCard key={g.id} goal={g} />
      ))}
    </Screen>
  );
}
