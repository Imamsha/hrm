import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Text } from '@/components/primitives';
import { signOut } from '@/features/auth/session';
import { useTheme } from '@/theme/theme';
import { MAX_UNLOCK_FAILURES, unlock, useAppLock } from './app-lock';

/**
 * Covers the app while it is locked, and while it is not in front if the lock is on or a sensitive
 * screen is open (so the app switcher never shows payslips or documents).
 */
export function LockGate() {
  const t = useTheme();
  const { locked, inactive, enabled, sensitive, failures } = useAppLock();
  const cover = locked || (inactive && (enabled || sensitive > 0));

  useEffect(() => {
    if (locked && !inactive) void unlock();
  }, [locked, inactive]);

  if (!cover) return null;
  return (
    <View
      style={[StyleSheet.absoluteFill, styles.cover, { backgroundColor: t.colors.background }]}
      accessibilityViewIsModal
    >
      <Text variant="title">HRM Platform</Text>
      {locked ? (
        <>
          <Text muted style={{ textAlign: 'center' }}>
            Locked. Use your fingerprint, face or device PIN to continue.
          </Text>
          {failures > 0 ? (
            <Text muted>
              {String(MAX_UNLOCK_FAILURES - failures)} attempt
              {MAX_UNLOCK_FAILURES - failures === 1 ? '' : 's'} left before you are signed out.
            </Text>
          ) : null}
          <View style={styles.actions}>
            <Button
              label="Unlock"
              onPress={() => {
                void unlock();
              }}
            />
            <Button
              label="Sign out"
              variant="outline"
              onPress={() => {
                void signOut();
              }}
            />
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  cover: { alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24, zIndex: 100 },
  actions: { alignSelf: 'stretch', gap: 12 },
});
