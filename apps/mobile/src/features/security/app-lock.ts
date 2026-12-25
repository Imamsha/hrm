import * as LocalAuthentication from 'expo-local-authentication';
import { usePreventScreenCapture } from 'expo-screen-capture';
import { useEffect, useId } from 'react';
import { AppState } from 'react-native';
import { create } from 'zustand';
import { onSignOut, signOut } from '@/features/auth/session';
import { secureJson, userKey } from '@/lib/secure-storage';

/** Time in the background before the app asks to unlock again (ADR-023). */
export const LOCK_GRACE_MS = 30_000;
/** Failed unlocks before the app signs out. */
export const MAX_UNLOCK_FAILURES = 5;

interface AppLockState {
  /** The user turned the app lock on (per user, stored in the keystore). */
  enabled: boolean;
  locked: boolean;
  failures: number;
  /** The app is not in the foreground (cover the screen for the app switcher). */
  inactive: boolean;
  /** Sensitive screens currently shown (payslips, documents, bank details). */
  sensitive: number;
}

export const useAppLock = create<AppLockState>()(() => ({
  enabled: false,
  locked: false,
  failures: 0,
  inactive: false,
  sensitive: 0,
}));

const lockKey = (userId: string) => userKey('appLock', userId);

onSignOut(async (userId) => {
  await secureJson.remove(lockKey(userId));
  useAppLock.setState({ enabled: false, locked: false, failures: 0 });
});

/** After sign-in or an app start: lock straight away if the user turned the lock on. */
export async function loadAppLock(userId: string): Promise<void> {
  const enabled = (await secureJson.get<boolean>(lockKey(userId))) === true;
  useAppLock.setState({ enabled, locked: enabled, failures: 0 });
}

/** The device must have biometrics or at least a screen-lock passcode. */
export async function appLockAvailability(): Promise<{ ok: boolean; reason?: string }> {
  const level = await LocalAuthentication.getEnrolledLevelAsync();
  if (level === LocalAuthentication.SecurityLevel.NONE)
    return {
      ok: false,
      reason: 'Set up a screen lock (PIN, fingerprint or face) on this device first.',
    };
  return { ok: true };
}

async function authenticate(promptMessage: string) {
  return LocalAuthentication.authenticateAsync({
    promptMessage,
    disableDeviceFallback: false,
    cancelLabel: 'Cancel',
  });
}

/** Turning the lock on asks for the biometric or PIN once, so the user knows it works. */
export async function setAppLockEnabled(userId: string, on: boolean): Promise<boolean> {
  if (on) {
    const available = await appLockAvailability();
    if (!available.ok) return false;
    const result = await authenticate('Confirm to turn on the app lock');
    if (!result.success) return false;
  }
  await secureJson.set(lockKey(userId), on);
  useAppLock.setState({ enabled: on, locked: false, failures: 0 });
  return true;
}

const CANCELLED = new Set(['user_cancel', 'system_cancel', 'app_cancel']);

export async function unlock(): Promise<boolean> {
  const result = await authenticate('Unlock HRM Platform');
  if (result.success) {
    useAppLock.setState({ locked: false, failures: 0 });
    return true;
  }
  if (!CANCELLED.has(result.error)) {
    const failures = useAppLock.getState().failures + 1;
    useAppLock.setState({ failures });
    if (failures >= MAX_UNLOCK_FAILURES) await signOut();
  }
  return false;
}

/** Locks after the grace period in the background; tracks when the app is not in front. */
export function watchAppState(now: () => number = Date.now): () => void {
  let backgroundAt: number | null = null;
  const sub = AppState.addEventListener('change', (state) => {
    useAppLock.setState({ inactive: state !== 'active' });
    if (state === 'background') backgroundAt = now();
    if (state === 'active') {
      const { enabled } = useAppLock.getState();
      if (enabled && backgroundAt !== null && now() - backgroundAt > LOCK_GRACE_MS)
        useAppLock.setState({ locked: true });
      backgroundAt = null;
    }
  });
  return () => {
    sub.remove();
  };
}

/**
 * Marks a screen as sensitive: no screenshots or screen recording (on Android this also blanks the
 * app-switcher thumbnail), and the privacy cover shows while the app is not in front.
 */
export function useSensitiveScreen(): void {
  const key = useId();
  usePreventScreenCapture(key);
  useEffect(() => {
    useAppLock.setState((s) => ({ sensitive: s.sensitive + 1 }));
    return () => {
      useAppLock.setState((s) => ({ sensitive: Math.max(0, s.sensitive - 1) }));
    };
  }, []);
}
