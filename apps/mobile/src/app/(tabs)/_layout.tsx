import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router';
import type { ComponentProps } from 'react';
import { useAuth } from '@/features/auth/auth-store';
import { useUnreadCount } from '@/features/notifications/notifications-api';
import { useTheme } from '@/theme/theme';

type Icon = ComponentProps<typeof Ionicons>['name'];

function TabIcon({ name, focused, size }: { name: Icon; focused: boolean; size: number }) {
  const t = useTheme();
  return (
    <Ionicons
      name={name}
      size={size}
      color={focused ? t.colors.primary : t.colors.mutedForeground}
    />
  );
}

const icon =
  (name: Icon) =>
  ({ focused, size }: { focused: boolean; size: number }) => (
    <TabIcon name={name} focused={focused} size={size} />
  );

/** Bottom tabs; a tab shows only with the permission its screens need (as on the web). */
export default function TabsLayout() {
  const t = useTheme();
  const permissions = useAuth((s) => s.session?.permissions ?? []);
  const has = (p: string) => permissions.includes(p as never);
  const unread = useUnreadCount().data?.unread ?? 0;
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: t.colors.background },
        headerTintColor: t.colors.foreground,
        headerShadowVisible: false,
        tabBarActiveTintColor: t.colors.primary,
        tabBarInactiveTintColor: t.colors.mutedForeground,
        tabBarStyle: { backgroundColor: t.colors.card, borderTopColor: t.colors.border },
        sceneStyle: { backgroundColor: t.colors.background },
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Home', tabBarIcon: icon('home-outline') }} />
      <Tabs.Screen
        name="attendance"
        options={{
          title: 'Attendance',
          tabBarIcon: icon('time-outline'),
          href: has('attendance.self.use') ? undefined : null,
        }}
      />
      <Tabs.Screen
        name="leave"
        options={{
          title: 'Leave',
          tabBarIcon: icon('calendar-outline'),
          href: has('leave.self.use') ? undefined : null,
        }}
      />
      <Tabs.Screen
        name="inbox"
        options={{
          title: 'Inbox',
          tabBarIcon: icon('notifications-outline'),
          tabBarBadge: unread ? (unread > 99 ? '99+' : unread) : undefined,
          tabBarBadgeStyle: { backgroundColor: t.colors.destructive },
        }}
      />
      <Tabs.Screen name="more" options={{ title: 'More', tabBarIcon: icon('menu-outline') }} />
    </Tabs>
  );
}
