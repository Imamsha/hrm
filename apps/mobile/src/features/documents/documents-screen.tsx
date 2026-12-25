import type {
  EmployeeDetails,
  EmployeeDocumentItem,
  GeneratedDocumentItem,
  LibraryDocumentItem,
} from '@hrm/shared-types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, ListRow, QueryState, Screen, TextField } from '@/components/ui';
import { useSensitiveScreen } from '@/features/security/app-lock';
import { api, errorMessage } from '@/lib/api';
import { openProtectedFile } from '@/lib/files';
import { useOnline } from '@/lib/offline';

const DOCS = ['documents'] as const;

function AcceptCard({ d, onDone }: { d: GeneratedDocumentItem; onDone: () => void }) {
  const [busy, setBusy] = useState<'accept' | 'decline' | 'open' | null>(null);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const run = (key: 'accept' | 'decline' | 'open', fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    void fn()
      .then(() => {
        if (key !== 'open') onDone();
      })
      .catch((e: unknown) => {
        setError(errorMessage(e));
      })
      .finally(() => {
        setBusy(null);
      });
  };
  return (
    <Card>
      <Text variant="label">{d.title}</Text>
      <Text muted>Waiting for you to accept. Read it first.</Text>
      <Button
        label="Read document"
        variant="outline"
        loading={busy === 'open'}
        onPress={() => {
          run('open', () => openProtectedFile(`/documents/${d.id}/file`, `${d.title}.pdf`));
        }}
      />
      {declining ? (
        <>
          <TextField
            label="Reason for declining"
            value={reason}
            onChangeText={setReason}
            multiline
            maxLength={500}
          />
          <Button
            label="Decline"
            variant="outline"
            disabled={!reason.trim()}
            loading={busy === 'decline'}
            onPress={() => {
              run('decline', () =>
                api.post(`/documents/${d.id}/decline`, { reason: reason.trim() }),
              );
            }}
          />
        </>
      ) : (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Button
              label="Accept"
              loading={busy === 'accept'}
              onPress={() => {
                run('accept', () => api.post(`/documents/${d.id}/accept`));
              }}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Button
              label="Decline…"
              variant="outline"
              onPress={() => {
                setDeclining(true);
              }}
            />
          </View>
        </View>
      )}
      {error ? <Banner tone="destructive">{error}</Banner> : null}
    </Card>
  );
}

/**
 * Letters to accept, my letters, policies to acknowledge and my records. Nothing is kept on the
 * phone; files open in the share sheet and are deleted afterwards.
 */
export function DocumentsScreen() {
  useSensitiveScreen();
  const online = useOnline();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const me = useQuery({
    queryKey: ['me', 'employee'],
    queryFn: () => api.get<EmployeeDetails>('/me/employee'),
  });
  const letters = useQuery({
    queryKey: [...DOCS, 'letters'],
    queryFn: () => api.get<GeneratedDocumentItem[]>('/documents'),
  });
  const library = useQuery({
    queryKey: [...DOCS, 'library'],
    queryFn: () => api.get<LibraryDocumentItem[]>('/library'),
  });
  const records = useQuery({
    queryKey: [...DOCS, 'records'],
    queryFn: () => api.get<EmployeeDocumentItem[]>('/me/employee/documents'),
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: DOCS });
  };
  const open = (path: string, name: string, type?: string) => {
    setError(null);
    void openProtectedFile(path, name, type).catch((e: unknown) => {
      setError(errorMessage(e));
    });
  };

  const myId = me.data?.id;
  const mine = (letters.data ?? []).filter((d) => d.canAccept || d.employee?.id === myId);
  const toAccept = mine.filter((d) => d.canAccept);
  const others = mine.filter((d) => !d.canAccept);
  const toAcknowledge = (library.data ?? []).filter(
    (l) => l.requiresAcknowledgement && !l.acknowledgedAt,
  );

  return (
    <Screen title="Documents" refreshing={letters.isRefetching} onRefresh={refresh}>
      {!online ? (
        <Banner tone="warning">Documents are not stored on this phone. Connect to see them.</Banner>
      ) : null}
      <QueryState
        pending={letters.isPending && online}
        error={letters.error ? errorMessage(letters.error) : null}
        errorTitle="Could not load your documents"
        onRetry={refresh}
      />
      {error ? <Banner tone="destructive">{error}</Banner> : null}
      {toAccept.map((d) => (
        <AcceptCard key={d.id} d={d} onDone={refresh} />
      ))}
      {toAcknowledge.map((l) => (
        <Card key={l.id}>
          <Text variant="label">{l.title}</Text>
          <Text muted>Please read and acknowledge this policy (version {String(l.version)}).</Text>
          <Button
            label="Read policy"
            variant="outline"
            onPress={() => {
              open(`/library/${l.id}/file`, l.fileName);
            }}
          />
          <Button
            label="I have read it"
            onPress={() => {
              setError(null);
              void api
                .post(`/library/${l.id}/acknowledge`)
                .then(refresh)
                .catch((e: unknown) => {
                  setError(errorMessage(e));
                });
            }}
          />
        </Card>
      ))}
      {others.length ? (
        <Card>
          <Text variant="heading">My letters</Text>
          {others.map((d) => (
            <ListRow
              key={d.id}
              title={d.title}
              subtitle={
                d.status === 'ACCEPTED' ? 'Accepted' : d.status === 'DECLINED' ? 'Declined' : null
              }
              onPress={() => {
                open(`/documents/${d.id}/file`, `${d.title}.pdf`);
              }}
            />
          ))}
        </Card>
      ) : null}
      {records.data?.length ? (
        <Card>
          <Text variant="heading">My records</Text>
          {records.data.map((r) => (
            <ListRow
              key={r.id}
              title={r.title}
              subtitle={r.fileName}
              onPress={() => {
                open(`/me/employee/documents/${r.id}/download`, r.fileName, r.contentType);
              }}
            />
          ))}
        </Card>
      ) : null}
      {library.data?.length ? (
        <Card>
          <Text variant="heading">Policies</Text>
          {library.data.map((l) => (
            <ListRow
              key={l.id}
              title={l.title}
              subtitle={l.acknowledgedAt ? 'Acknowledged' : l.category}
              onPress={() => {
                open(`/library/${l.id}/file`, l.fileName);
              }}
            />
          ))}
        </Card>
      ) : null}
      {letters.data && !mine.length && !library.data?.length && !records.data?.length ? (
        <Text muted>No documents yet.</Text>
      ) : null}
    </Screen>
  );
}
