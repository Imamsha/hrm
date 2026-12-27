import DateTimePicker from '@react-native-community/datetimepicker';
import type { ReactNode } from 'react';
import { useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  type TextInputProps,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/theme/theme';
import { Button, Card, Text } from './primitives';

/** Scrollable screen body with pull-to-refresh and safe-area padding. */
export function Screen({
  children,
  refreshing,
  onRefresh,
  title,
}: {
  children: ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
  title?: string;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      style={{ backgroundColor: t.colors.background }}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        onRefresh ? (
          <RefreshControl
            refreshing={Boolean(refreshing)}
            onRefresh={onRefresh}
            tintColor={t.colors.primary}
          />
        ) : undefined
      }
    >
      {title ? (
        <Text variant="title" accessibilityRole="header">
          {title}
        </Text>
      ) : null}
      {children}
    </ScrollView>
  );
}

/** Loading, error and empty states for a query, so every screen says what is happening. */
export function QueryState({
  pending,
  error,
  errorTitle,
  onRetry,
}: {
  pending: boolean;
  error: string | null;
  errorTitle: string;
  onRetry?: () => void;
}) {
  const t = useTheme();
  if (pending)
    return (
      <View style={styles.loading} accessibilityRole="progressbar" accessibilityLabel="Loading">
        <ActivityIndicator color={t.colors.primary} />
        <Text muted>Loading…</Text>
      </View>
    );
  if (!error) return null;
  return (
    <Card>
      <Text variant="heading">{errorTitle}</Text>
      <Text muted>{error}</Text>
      {onRetry ? <Button label="Try again" variant="outline" onPress={onRetry} /> : null}
    </Card>
  );
}

export function Banner({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'warning' | 'destructive' | 'success';
  children: ReactNode;
}) {
  const t = useTheme();
  const color = {
    info: t.colors.info,
    warning: t.colors.warning,
    destructive: t.colors.destructive,
    success: t.colors.success,
  }[tone];
  return (
    <View
      accessibilityRole="alert"
      style={[
        styles.banner,
        { borderColor: color, borderRadius: t.radius.lg, backgroundColor: t.colors.card },
      ]}
    >
      <View style={[styles.bar, { backgroundColor: color }]} />
      <View style={{ flex: 1, gap: 2 }}>
        {typeof children === 'string' ? <Text>{children}</Text> : children}
      </View>
    </View>
  );
}

/** Label + value line used in detail cards. */
export function Field({ label, value }: { label: string; value: ReactNode }) {
  return (
    <View style={styles.field}>
      <Text variant="caption" muted>
        {label}
      </Text>
      {typeof value === 'string' || typeof value === 'number' ? (
        <Text>{value}</Text>
      ) : (
        (value ?? <Text>—</Text>)
      )}
    </View>
  );
}

/** A tappable list row with a title, a subtitle and an optional trailing value. */
export function ListRow({
  title,
  subtitle,
  trailing,
  onPress,
  accessibilityLabel,
}: {
  title: string;
  subtitle?: string | null;
  trailing?: string | null;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const t = useTheme();
  const body = (
    <View style={styles.row}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="label">{title}</Text>
        {subtitle ? (
          <Text variant="caption" muted>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing ? (
        <Text variant="label" style={styles.trailing}>
          {trailing}
        </Text>
      ) : null}
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      onPress={onPress}
      style={({ pressed }) => [
        { borderRadius: t.radius.md, backgroundColor: pressed ? t.colors.muted : 'transparent' },
      ]}
    >
      {body}
    </Pressable>
  );
}

export function TextField({
  label,
  error,
  ...props
}: TextInputProps & { label: string; error?: string | null }) {
  const t = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <Text variant="label">{label}</Text>
      <TextInput
        accessibilityLabel={label}
        accessibilityHint={error ?? undefined}
        placeholderTextColor={t.colors.mutedForeground}
        style={[
          styles.input,
          {
            borderColor: error ? t.colors.destructive : t.colors.input,
            borderRadius: t.radius.lg,
            color: t.colors.foreground,
            minHeight: props.multiline ? 88 : 44,
          },
        ]}
        {...props}
      />
      {error ? (
        <Text
          variant="caption"
          accessibilityLiveRegion="polite"
          style={{ color: t.colors.destructive }}
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** Single choice as a wrap of chips (short option lists: leave types, categories, sessions). */
export function Choice<V extends string>({
  label,
  value,
  options,
  onChange,
  error,
}: {
  label: string;
  value: V | null;
  options: { value: V; label: string }[];
  onChange: (v: V) => void;
  error?: string | null;
}) {
  const t = useTheme();
  return (
    <View style={{ gap: 6 }} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <Text variant="label">{label}</Text>
      <View style={styles.chips}>
        {options.map((o) => {
          const on = o.value === value;
          return (
            <Pressable
              key={o.value}
              accessibilityRole="radio"
              accessibilityLabel={o.label}
              accessibilityState={{ checked: on }}
              onPress={() => {
                onChange(o.value);
              }}
              style={[
                styles.chip,
                {
                  borderRadius: t.radius.full,
                  borderColor: on ? t.colors.primary : t.colors.input,
                  backgroundColor: on ? t.colors.primary : 'transparent',
                },
              ]}
            >
              <Text
                variant="caption"
                style={{ color: on ? t.colors.primaryForeground : t.colors.foreground }}
              >
                {o.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {error ? (
        <Text
          variant="caption"
          accessibilityLiveRegion="polite"
          style={{ color: t.colors.destructive }}
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const isoDay = (d: Date) =>
  `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Date picker field holding an ISO day (`YYYY-MM-DD`). */
export function DateField({
  label,
  value,
  onChange,
  error,
}: {
  label: string;
  value: string;
  onChange: (iso: string) => void;
  error?: string | null;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const [y, m, d] = value.split('-').map(Number);
  const date = y && m && d ? new Date(y, m - 1, d) : new Date();
  return (
    <View style={{ gap: 6 }}>
      <Text variant="label">{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value || 'not set'}`}
        onPress={() => {
          setOpen(true);
        }}
        style={[
          styles.input,
          {
            justifyContent: 'center',
            borderColor: error ? t.colors.destructive : t.colors.input,
            borderRadius: t.radius.lg,
            minHeight: 44,
          },
        ]}
      >
        <Text>{value || 'Choose a date'}</Text>
      </Pressable>
      {open ? (
        <DateTimePicker
          value={date}
          mode="date"
          display={Platform.OS === 'ios' ? 'inline' : 'default'}
          onValueChange={(_event, picked) => {
            setOpen(false);
            onChange(isoDay(picked));
          }}
          onDismiss={() => {
            setOpen(false);
          }}
        />
      ) : null}
      {error ? (
        <Text
          variant="caption"
          accessibilityLiveRegion="polite"
          style={{ color: t.colors.destructive }}
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // Readable line length on tablets and in landscape.
  content: { padding: 16, gap: 12, width: '100%', maxWidth: 720, alignSelf: 'center' },
  loading: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
  trailing: { maxWidth: '45%', textAlign: 'right' },
  banner: {
    flexDirection: 'row',
    gap: 10,
    padding: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'stretch',
  },
  bar: { width: 3, borderRadius: 2 },
  field: { gap: 2 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    minHeight: 44,
  },
  input: { borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 8,
    minHeight: 44,
    minWidth: 44,
    maxWidth: '100%',
    justifyContent: 'center',
  },
});
