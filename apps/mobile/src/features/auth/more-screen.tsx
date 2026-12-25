import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Button, Card, Text } from '@/components/primitives';
import { ListRow, Screen } from '@/components/ui';
import { useAuth } from './auth-store';
import { signOut } from './session';

/** Everything else: approvals, pay, time, talent, helpdesk, assistant, settings, sign out. */
export function MoreScreen() {
  const router = useRouter();
  const session = useAuth((s) => s.session);
  const [busy, setBusy] = useState(false);
  if (!session) return null;
  const self = session.permissions.includes('employees.self.access');
  const ai = session.permissions.includes('ai.assistant.use');
  const go =
    (
      path:
        | '/approvals'
        | '/payslips'
        | '/timesheet'
        | '/goals'
        | '/surveys'
        | '/helpdesk'
        | '/assistant'
        | '/expenses'
        | '/documents'
        | '/profile'
        | '/notification-settings'
        | '/security'
        | '/status',
    ) =>
    () => {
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
      {self ? (
        <Card>
          <ListRow
            title="Approvals"
            subtitle="Requests waiting for your decision"
            onPress={go('/approvals')}
          />
          <ListRow title="Payslips" subtitle="Pay and tax documents" onPress={go('/payslips')} />
          <ListRow
            title="Timesheet"
            subtitle="Log hours to your projects"
            onPress={go('/timesheet')}
          />
          <ListRow title="Goals" subtitle="Progress and check-ins" onPress={go('/goals')} />
          <ListRow title="Surveys" onPress={go('/surveys')} />
          <ListRow title="Helpdesk" subtitle="Ask HR, IT or admin" onPress={go('/helpdesk')} />
          {ai ? <ListRow title="HR assistant" onPress={go('/assistant')} /> : null}
        </Card>
      ) : null}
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
          title="Notifications"
          subtitle="Push on this phone"
          onPress={go('/notification-settings')}
        />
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
