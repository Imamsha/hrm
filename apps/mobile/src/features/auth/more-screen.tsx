import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Button, Card, Text } from '@/components/primitives';
import { ListRow, Screen } from '@/components/ui';
import { useAuth } from './auth-store';
import { signOut } from './session';

/** Everything else: expenses, documents, profile, security, system status, sign out. */
export function MoreScreen() {
  const router = useRouter();
  const session = useAuth((s) => s.session);
  const [busy, setBusy] = useState(false);
  if (!session) return null;
  const self = session.permissions.includes('employees.self.access');
  const go = (path: '/expenses' | '/documents' | '/profile' | '/security' | '/status') => () => {
    router.push(path);
  };
  return (
    <Screen title="More">
      <Card>
        <Text variant="label">{session.user.fullName}</Text>
        <Text muted>{session.user.email}</Text>
        {session.activeOrganization?.roles.length ? (
          <Text variant="caption" muted>
            {session.activeOrganization.roles.map((r) => r.name).join(', ')}
          </Text>
        ) : null}
      </Card>
      <Card>
        {self ? (
          <ListRow title="Expenses" subtitle="Claims and receipts" onPress={go('/expenses')} />
        ) : null}
        {self ? (
          <ListRow
            title="Documents"
            subtitle="Letters, policies and records"
            onPress={go('/documents')}
          />
        ) : null}
        {self ? <ListRow title="My profile" onPress={go('/profile')} /> : null}
        <ListRow
          title="Security"
          subtitle="App lock and data on this phone"
          onPress={go('/security')}
        />
        <ListRow title="System status" onPress={go('/status')} />
      </Card>
      <Button
        label="Sign out"
        variant="outline"
        loading={busy}
        onPress={() => {
          setBusy(true);
          void signOut().finally(() => {
            setBusy(false);
          });
        }}
      />
    </Screen>
  );
}
