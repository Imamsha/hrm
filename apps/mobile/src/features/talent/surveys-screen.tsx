import type { SurveyItem, SurveyQuestionItem } from '@hrm/shared-types';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, Choice, ListRow, QueryState, Screen, TextField } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useOnline } from '@/lib/offline';
import { useRespond, useSurveys } from './talent-api';

const open = (s: SurveyItem) => s.status === 'PUBLISHED';

/** Surveys open to me. */
export function SurveysScreen() {
  const router = useRouter();
  const online = useOnline();
  const surveys = useSurveys();
  const mine = (surveys.data ?? []).filter((s) => open(s) && (s.canRespond || s.hasResponded));
  return (
    <Screen
      title="Surveys"
      refreshing={surveys.isRefetching}
      onRefresh={() => void surveys.refetch()}
    >
      <QueryState
        pending={surveys.isPending && online}
        error={surveys.error ? errorMessage(surveys.error) : null}
        errorTitle="Could not load surveys"
        onRetry={() => void surveys.refetch()}
      />
      {surveys.data && !mine.length ? <Text muted>No open surveys for you.</Text> : null}
      {mine.length ? (
        <Card>
          {mine.map((s) => (
            <ListRow
              key={s.id}
              title={s.title}
              subtitle={`${s.hasResponded ? 'Answered' : 'Open'} · closes ${s.closesAt.slice(0, 10)}${s.anonymous ? ' · anonymous' : ''}`}
              onPress={() => {
                router.push({ pathname: '/surveys/[id]', params: { id: s.id } });
              }}
            />
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}

function Question({
  q,
  value,
  onChange,
}: {
  q: SurveyQuestionItem;
  value: number | string | null;
  onChange: (v: number | string) => void;
}) {
  const label = `${q.text}${q.required ? '' : ' (optional)'}`;
  if (q.type === 'RATING' || q.type === 'ENPS') {
    const from = q.type === 'RATING' ? 1 : 0;
    const to = q.type === 'RATING' ? 5 : 10;
    return (
      <Choice
        label={label}
        value={value === null ? null : String(value)}
        options={Array.from({ length: to - from + 1 }, (_, i) => ({
          value: String(from + i),
          label: String(from + i),
        }))}
        onChange={(v) => {
          onChange(Number(v));
        }}
      />
    );
  }
  if (q.type === 'CHOICE')
    return (
      <Choice
        label={label}
        value={typeof value === 'string' ? value : null}
        options={(q.options ?? []).map((o) => ({ value: o, label: o }))}
        onChange={onChange}
      />
    );
  return (
    <TextField
      label={label}
      value={typeof value === 'string' ? value : ''}
      onChangeText={onChange}
      multiline
      maxLength={5000}
    />
  );
}

/** Answer one survey. */
export function SurveyScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const online = useOnline();
  const surveys = useSurveys();
  const respond = useRespond(id);
  const [answers, setAnswers] = useState<Record<string, number | string | null>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const survey = surveys.data?.find((s) => s.id === id);

  return (
    <Screen title={survey?.title ?? 'Survey'}>
      <QueryState
        pending={surveys.isPending && online}
        error={surveys.error ? errorMessage(surveys.error) : null}
        errorTitle="Could not load the survey"
        onRetry={() => void surveys.refetch()}
      />
      {surveys.data && !survey ? <Text muted>This survey is not open to you.</Text> : null}
      {survey ? (
        <>
          {survey.description ? <Text muted>{survey.description}</Text> : null}
          {survey.anonymous ? (
            <Banner>Your answers are anonymous: results show only for groups large enough.</Banner>
          ) : null}
          {survey.hasResponded ? (
            <Banner tone="success">You have answered this survey. Thank you.</Banner>
          ) : !survey.canRespond ? (
            <Text muted>This survey is not taking answers.</Text>
          ) : (
            <>
              {survey.questions.map((q) => (
                <Card key={q.id}>
                  <Question
                    q={q}
                    value={answers[q.id] ?? null}
                    onChange={(v) => {
                      setAnswers({ ...answers, [q.id]: v });
                    }}
                  />
                </Card>
              ))}
              {problem ? <Banner tone="destructive">{problem}</Banner> : null}
              <Button
                label="Send answers"
                disabled={!online}
                loading={respond.isPending}
                onPress={() => {
                  const missing = survey.questions.find(
                    (q) =>
                      q.required &&
                      (answers[q.id] === undefined ||
                        answers[q.id] === null ||
                        answers[q.id] === ''),
                  );
                  if (missing) {
                    setProblem(`Answer “${missing.text}”`);
                    return;
                  }
                  setProblem(null);
                  respond.mutate(answers, {
                    onSuccess: () => {
                      router.back();
                    },
                    onError: (e) => {
                      setProblem(errorMessage(e));
                    },
                  });
                }}
              />
            </>
          )}
        </>
      ) : null}
    </Screen>
  );
}
