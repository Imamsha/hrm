import type { TodayAttendance } from '@hrm/shared-types';
import { useQueryClient } from '@tanstack/react-query';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, Screen } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useOnline } from '@/lib/offline';
import { kioskToken } from './kiosk-token';
import { newPunchId, TODAY_KEY } from './punch-queue';

/** Scan the kiosk's rotating QR code to clock in or out (needs a connection: tokens expire). */
export function QrScanScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const online = useOnline();
  const [permission, requestPermission] = useCameraPermissions();
  const [status, setStatus] = useState<{ tone: 'success' | 'destructive'; text: string } | null>(
    null,
  );
  const handled = useRef(false);

  const onScan = async (data: string) => {
    if (handled.current) return;
    const token = kioskToken(data);
    if (!token) return;
    handled.current = true;
    try {
      const today = await api.post<TodayAttendance>('/me/attendance/punches', {
        source: 'MOBILE',
        qrToken: token,
        clientPunchId: newPunchId(),
      });
      queryClient.setQueryData(TODAY_KEY, today);
      const last = today.punches.at(-1);
      setStatus({
        tone: 'success',
        text: last?.direction === 'OUT' ? 'Clocked out at the kiosk.' : 'Clocked in at the kiosk.',
      });
    } catch (err) {
      setStatus({ tone: 'destructive', text: errorMessage(err) });
      handled.current = false;
    }
  };

  if (!online)
    return (
      <Screen title="Scan kiosk QR">
        <Banner tone="warning">QR clock-in needs a connection. Connect and try again.</Banner>
      </Screen>
    );
  if (!permission) return <Screen title="Scan kiosk QR">{null}</Screen>;
  if (!permission.granted)
    return (
      <Screen title="Scan kiosk QR">
        <Card>
          <Text>Allow camera access to scan the QR code shown on the attendance kiosk.</Text>
          <Button label="Allow camera" onPress={() => void requestPermission()} />
        </Card>
      </Screen>
    );

  return (
    <View style={styles.fill}>
      {status?.tone === 'success' ? null : (
        <CameraView
          style={styles.fill}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={({ data }) => void onScan(data)}
          accessibilityLabel="Camera viewfinder for the kiosk QR code"
        />
      )}
      <View style={styles.panel}>
        {status ? (
          <Banner tone={status.tone}>{status.text}</Banner>
        ) : (
          <Banner>Point the camera at the QR code on the kiosk screen.</Banner>
        )}
        {status?.tone === 'success' ? (
          <Button
            label="Done"
            onPress={() => {
              router.back();
            }}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  panel: { position: 'absolute', left: 16, right: 16, bottom: 32, gap: 12 },
});
