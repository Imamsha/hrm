import { emailSchema, totpCodeSchema } from '@hrm/validation';
import { useState } from 'react';
import {
  Image,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Text } from '@/components/primitives';
import { errorMessage } from '@/lib/api';
import { useTheme } from '@/theme/theme';
import { signIn, verifyMfa } from './session';
import LOGO from '../../../assets/logo.png';

function Field(props: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  secureTextEntry?: boolean;
  keyboardType?: 'email-address' | 'number-pad' | 'default';
  autoComplete?: 'email' | 'password' | 'one-time-code';
}) {
  const t = useTheme();
  return (
    <View style={styles.field}>
      <Text variant="label">{props.label}</Text>
      <TextInput
        accessibilityLabel={props.label}
        value={props.value}
        onChangeText={props.onChangeText}
        secureTextEntry={props.secureTextEntry ?? false}
        keyboardType={props.keyboardType ?? 'default'}
        autoComplete={props.autoComplete ?? 'off'}
        autoCapitalize="none"
        autoCorrect={false}
        style={[
          styles.input,
          {
            borderColor: t.colors.input,
            color: t.colors.foreground,
            backgroundColor: t.colors.background,
          },
        ]}
        placeholderTextColor={t.colors.mutedForeground}
      />
    </View>
  );
}

export function LoginScreen() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError(null);
    if (mfaToken) {
      const parsed = totpCodeSchema.safeParse(code);
      if (!parsed.success) {
        setError(parsed.error.issues[0]?.message ?? 'Invalid code');
        return;
      }
      setBusy(true);
      try {
        await verifyMfa(mfaToken, parsed.data);
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setBusy(false);
      }
      return;
    }
    const parsedEmail = emailSchema.safeParse(email);
    if (!parsedEmail.success || password.length === 0) {
      setError('Enter your e-mail and password');
      return;
    }
    setBusy(true);
    try {
      const challenge = await signIn(parsedEmail.data, password);
      if (challenge) setMfaToken(challenge.mfaToken);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: t.colors.subtle }}
    >
      <ScrollView
        contentContainerStyle={[
          styles.screen,
          { paddingTop: insets.top + 48, paddingBottom: insets.bottom + 24 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <Image source={LOGO} style={styles.logo} accessibilityIgnoresInvertColors />
        <Text variant="title">{mfaToken ? 'Two-factor verification' : 'Sign in'}</Text>
        <Text muted>
          {mfaToken ? 'Enter the code from your authenticator app.' : 'HRM Platform'}
        </Text>
        <Card style={styles.card}>
          {error ? (
            <Text accessibilityRole="alert" style={{ color: t.colors.destructive }}>
              {error}
            </Text>
          ) : null}
          {mfaToken ? (
            <Field
              label="Authentication code"
              value={code}
              onChangeText={setCode}
              keyboardType="number-pad"
              autoComplete="one-time-code"
            />
          ) : (
            <>
              <Field
                label="Email"
                value={email}
                onChangeText={setEmail}
                keyboardType="email-address"
                autoComplete="email"
              />
              <Field
                label="Password"
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                autoComplete="password"
              />
            </>
          )}
          <Button
            label={mfaToken ? 'Verify' : 'Sign in'}
            onPress={() => void submit()}
            loading={busy}
          />
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  // Scrolls when the keyboard or large text leaves too little room; stays narrow on tablets.
  screen: { paddingHorizontal: 20, gap: 8, width: '100%', maxWidth: 480, alignSelf: 'center' },
  logo: { width: 64, height: 64, marginBottom: 8 },
  card: { marginTop: 16 },
  field: { gap: 6 },
  input: { minHeight: 44, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, fontSize: 15 },
});
