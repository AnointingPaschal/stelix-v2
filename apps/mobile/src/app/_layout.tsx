// MUST be the first import, before every other import: installs
// global.crypto.getRandomValues on Hermes (which ships no crypto global
// at all) before ethers / wallet / crypto code runs. No-op on web
// (its index.web.js is empty — web already has crypto). It does NOT
// load the Expo crypto package: the polyfill only touches a native
// module at call time, and crypto.ts falls back gracefully (Expo native
// module probe, then a labelled degraded DRBG) if the host Expo Go
// lacks one.
import 'react-native-get-random-values';
import { useEffect, useRef } from 'react';
import { Image, Platform, StyleSheet, Text, View } from 'react-native';
import { router, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppProvider, useApp } from '../store/AppContext';
import { CircleWalletProvider } from '../store/CircleWalletContext';
import MaintenanceScreen from '../components/MaintenanceScreen';
import { startLocalHistoryPolling } from '../lib/localHistory';
import { fireTxStatusAlert } from '../lib/activityAlerts';
import {
  ensurePushRegistration,
  routePathForNotification,
  setupPushNotificationHandler,
  startPushListeners,
  type PushPlatform,
} from '../lib/pushNotifications';
import { COLORS } from '../theme';

/** Shown while the stored-wallet check is still running, so a first
 *  load / reload never renders a blank white page. Same white/navy v1
 *  splash look as the Splash screen (logo, STELIX, tagline, mint line). */
function BootSplash() {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.glow}>
        <Image source={require('../../assets/icon.png')} style={styles.logo} resizeMode="contain" />
      </View>
      <Text style={styles.name}>S T E L I X</Text>
      <Text style={styles.tag}>Your Financial Discipline</Text>
      <View style={[styles.lineTrack, { bottom: 48 + insets.bottom }]}>
        <View style={styles.line} />
      </View>
    </View>
  );
}

function RootNavigator() {
  const { hydrated, maintenanceBlocksApp, address, settings } = useApp();
  // Local-history receipt poller: starts once the app has hydrated
  // (storage is ready) and runs while the app is open, so a pending
  // transaction updates even when the user is not on the History tab.
  // The first pass is the launch backfill — pending records left from
  // a previous session are picked up. Each pass is a no-op (zero
  // network calls) when nothing is pending. A record that confirms or
  // fails also fires its one activity alert (deduped by hash).
  useEffect(() => {
    if (!hydrated) return;
    return startLocalHistoryPolling(30_000, {
      onStatusChange: (record, _prev, next) => {
        if (next === 'confirmed' || next === 'failed') void fireTxStatusAlert(record, next);
      },
    });
  }, [hydrated]);
  // Push, set up once: the foreground handler + tap listeners. The
  // system permission prompt is NOT asked here — it is asked when the
  // user opens Notifications, where the reason is clear (see
  // app/notifications.tsx). Registration below is silent when
  // permission is not granted (no token, no prompt, no error).
  const pushPlatform: PushPlatform =
    Platform.OS === 'android' ? 'android' : Platform.OS === 'ios' ? 'ios' : 'web';
  const pushSetupRef = useRef(false);
  useEffect(() => {
    if (!hydrated || pushSetupRef.current) return;
    pushSetupRef.current = true;
    void setupPushNotificationHandler({ platform: pushPlatform });
    startPushListeners((data) => {
      router.push(
        routePathForNotification(data) as Parameters<typeof router.push>[0],
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);
  // Register the device token on launch and whenever the active wallet
  // or the notifications toggle changes (re-registration is skipped
  // when nothing changed — see lib/pushNotifications.ts).
  useEffect(() => {
    if (!hydrated || !address) return;
    void ensurePushRegistration({
      walletAddress: address,
      platform: pushPlatform,
      enabled: settings.pushEnabled,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, address, settings.pushEnabled]);
  if (!hydrated) return <BootSplash />;
  // Maintenance scope 'all': the whole wallet is behind the maintenance
  // screen until the admin switches it off (the admin portal itself is
  // never blocked, so this can always be turned off).
  if (maintenanceBlocksApp) return <MaintenanceScreen />;
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: COLORS.bg },
        animation: 'slide_from_right',
      }}
    >
      <Stack.Screen name="index" />
      <Stack.Screen name="onboarding" />
      <Stack.Screen name="create" />
      <Stack.Screen name="import" />
      <Stack.Screen name="wallet-setup" />
      <Stack.Screen name="circle" />
      <Stack.Screen name="unlock" />
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="token/[symbol]" />
      <Stack.Screen name="tx/[hash]" />
      <Stack.Screen name="send" />
      <Stack.Screen name="bridge" />
      <Stack.Screen name="receive" />
      <Stack.Screen name="vault/[id]" />
      <Stack.Screen name="notifications" />
      <Stack.Screen name="settings" />
      <Stack.Screen name="discipline" />
      <Stack.Screen name="import-token" options={{ presentation: 'modal' }} />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AppProvider>
        <CircleWalletProvider>
          <StatusBar style="dark" />
          <RootNavigator />
        </CircleWalletProvider>
      </AppProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  glow: {
    alignItems: 'center',
    backgroundColor: '#ECFDF5',
    borderColor: '#A7F3D0',
    borderRadius: 999,
    borderWidth: 1,
    height: 220,
    justifyContent: 'center',
    width: 220,
  },
  line: { backgroundColor: COLORS.mint, height: 2, width: '60%' },
  lineTrack: { alignItems: 'center', bottom: 48, left: 32, position: 'absolute', right: 32 },
  logo: { borderRadius: 999, height: 150, width: 150 },
  name: { color: COLORS.navy, fontSize: 24, fontWeight: '800', letterSpacing: 6, marginTop: 28 },
  root: { alignItems: 'center', backgroundColor: COLORS.bg, flex: 1, justifyContent: 'center' },
  tag: { color: COLORS.textMuted, fontSize: 13, fontWeight: '600', letterSpacing: 3, marginTop: 10 },
});
