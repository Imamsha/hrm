import type { ProjectItem, TimesheetItem } from '@hrm/shared-types';
import { timesheetSchema } from '@hrm/validation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';
import { Button, Card, StatusPill, Text } from '@/components/primitives';
import { Banner, Choice, QueryState, Screen, TextField } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useOnline } from '@/lib/offline';
import { useTheme } from '@/theme/theme';
import { addDays, iso, mondayOf, parse } from './week';

const TIMESHEETS = ['timesheets'] as const;

const dayName = (s: string) =>
  parse(s).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

const STATUS = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  SUBMITTED: { label: 'Waiting for approval', tone: 'neutral' },
  APPROVED: { label: 'Approved', tone: 'success' },
  REJECTED: { label: 'Returned', tone: 'destructive' },
} as const;

interface Row {
  key: string;
  date: string;
  projectId: string;
  hours: string;
  billable: boolean;
  note: string;
}

let rowCounter = 0;
const newKey = () => {
  rowCounter += 1;
  return `new-${String(rowCounter)}`;
};

function WeekEditor({ sheet, projects }: { sheet: TimesheetItem; projects: ProjectItem[] }) {
  const t = useTheme();
  const online = useOnline();
  const qc = useQueryClient();
  const days = Array.from({ length: 7 }, (_, i) => addDays(sheet.weekStart, i));
  // Seeded from the server copy; the parent remounts this editor when that copy changes.
  const [rows, setRows] = useState<Row[]>(() =>
    sheet.entries.map((e) => ({
      key: e.id,
      date: e.date,
      projectId: e.project.id,
      hours: e.hours,
      billable: e.billable,
      note: e.note ?? '',
    })),
  );
  const [problem, setProblem] = useState<string | null>(null);
  const editable = sheet.can.edit;
  const open = projects.filter(
    (p) =>
      p.myRole && p.myRole !== 'VIEWER' && p.status !== 'COMPLETED' && p.status !== 'CANCELLED',
  );
  const set = (i: number, patch: Partial<Row>) => {
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };
  const save = useMutation({
    mutationFn: async (submit: boolean) => {
      const parsed = timesheetSchema.safeParse({
        weekStart: sheet.weekStart,
        entries: rows.map((r) => ({
          date: r.date,
          projectId: r.projectId,
          hours: r.hours,
          billable: r.billable,
          note: r.note.trim() || null,
        })),
      });
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Check the entries');
      const saved = await api.put<TimesheetItem>('/me/timesheet', parsed.data);
      if (submit && saved.id) await api.post(`/timesheets/${saved.id}/submit`, {});
    },
    onMutate: () => {
      setProblem(null);
    },
    onError: (e) => {
      setProblem(errorMessage(e));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: TIMESHEETS }),
  });
  const total = rows.reduce((a, r) => a + (Number(r.hours) || 0), 0);

  return (
    <>
      <Card>
        <View style={styles.between}>
          <Text variant="heading">{total.toFixed(2)} h this week</Text>
          <StatusPill tone={STATUS[sheet.status].tone} label={STATUS[sheet.status].label} />
        </View>
        {sheet.status === 'REJECTED' && sheet.decisionNote ? (
          <Banner tone="warning">{`Returned: ${sheet.decisionNote}`}</Banner>
        ) : null}
        {sheet.approver ? <Text muted>Approver: {sheet.approver.displayName}</Text> : null}
      </Card>
      {rows.map((r, i) => (
        <Card key={r.key}>
          <Text variant="label">Entry {i + 1}</Text>
          <Choice
            label="Day"
            value={r.date}
            options={days.map((d) => ({ value: d, label: dayName(d) }))}
            onChange={(v) => {
              if (editable) set(i, { date: v });
            }}
          />
          <Choice
            label="Project"
            value={r.projectId || null}
            options={[
              ...open,
              ...projects.filter((p) => p.id === r.projectId && !open.includes(p)),
            ].map((p) => ({ value: p.id, label: p.name }))}
            onChange={(v) => {
              if (editable) set(i, { projectId: v });
            }}
          />
          <TextField
            label="Hours"
            value={r.hours}
            editable={editable}
            keyboardType="decimal-pad"
            onChangeText={(v) => {
              set(i, { hours: v });
            }}
          />
          <View style={styles.between}>
            <Text>Billable</Text>
            <Switch
              accessibilityLabel={`Billable, entry ${String(i + 1)}`}
              value={r.billable}
              disabled={!editable}
              trackColor={{ true: t.colors.primary, false: t.colors.input }}
              onValueChange={(v) => {
                set(i, { billable: v });
              }}
            />
          </View>
          <TextField
            label="Note"
            value={r.note}
            editable={editable}
            maxLength={500}
            onChangeText={(v) => {
              set(i, { note: v });
            }}
          />
          {editable ? (
            <Button
              label={`Remove entry ${String(i + 1)}`}
              variant="outline"
              onPress={() => {
                setRows(rows.filter((_, j) => j !== i));
              }}
            />
          ) : null}
        </Card>
      ))}
      {editable && !open.length ? (
        <Text muted>You are not on any open project, so there is nothing to log time to.</Text>
      ) : null}
      {problem ? <Banner tone="destructive">{problem}</Banner> : null}
      {editable ? (
        <>
          <Button
            label="Add entry"
            variant="outline"
            disabled={!open.length}
            onPress={() => {
              const today = iso(new Date());
              setRows([
                ...rows,
                {
                  key: newKey(),
                  date: days.includes(today) ? today : sheet.weekStart,
                  projectId: open.length === 1 ? (open[0]?.id ?? '') : '',
                  hours: '',
                  billable: true,
                  note: '',
                },
              ]);
            }}
          />
          <Button
            label="Save draft"
            variant="outline"
            disabled={!online}
            loading={save.isPending && !save.variables}
            onPress={() => {
              save.mutate(false);
            }}
          />
          {sheet.can.submit || sheet.status === 'DRAFT' || sheet.status === 'REJECTED' ? (
            <Button
              label="Submit for approval"
              disabled={!online || !rows.length}
              loading={save.isPending && save.variables}
              onPress={() => {
                save.mutate(true);
              }}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}

/** My week of time entries: log hours to my projects and send the week for approval. */
export function TimesheetScreen() {
  const online = useOnline();
  const [week, setWeek] = useState(() => mondayOf(iso(new Date())));
  const sheet = useQuery({
    queryKey: [...TIMESHEETS, 'mine', week],
    queryFn: () => api.get<TimesheetItem>('/me/timesheet', { query: { date: week } }),
  });
  const projects = useQuery({
    queryKey: [...TIMESHEETS, 'projects'],
    queryFn: () => api.get<ProjectItem[]>('/projects', { query: { mine: 'true' } }),
  });
  return (
    <Screen
      title="Timesheet"
      refreshing={sheet.isRefetching}
      onRefresh={() => void sheet.refetch()}
    >
      {!online ? <Banner tone="warning">Timesheets need a connection.</Banner> : null}
      <View style={styles.between}>
        <Button
          label="Previous week"
          variant="outline"
          onPress={() => {
            setWeek(addDays(week, -7));
          }}
        />
        <Button
          label="Next week"
          variant="outline"
          onPress={() => {
            setWeek(addDays(week, 7));
          }}
        />
      </View>
      <Text variant="label" accessibilityRole="header">
        Week of {dayName(week)}
      </Text>
      <QueryState
        pending={(sheet.isPending || projects.isPending) && online}
        error={sheet.error ? errorMessage(sheet.error) : null}
        errorTitle="Could not load the timesheet"
        onRetry={() => void sheet.refetch()}
      />
      {sheet.data ? (
        <WeekEditor
          key={`${sheet.data.weekStart}:${sheet.data.status}:${sheet.data.entries.map((e) => `${e.id}=${e.hours}`).join(',')}`}
          sheet={sheet.data}
          projects={projects.data ?? []}
        />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
});
