/** Screen 16 — Notifications: target progress, maturity, auto-sell,
 *  security alerts.
 *
 *  The list is real: stored notifications from the app plus alerts
 *  derived live from the user's own locks (see lib/notifications.ts) —
 *  maturing/matured locks, 50% / 80% / 100% of target, breached
 *  trailing stops, break cooling-off. "Mark all read" marks both.
 *  Read state for derived items is kept in kv storage. Empty state
 *  only when there is genuinely nothing to report. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Bell, ChevronLeft } from '../components/icons';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Linking from 'expo-linking';
import { COLORS } from '../theme';
import { useApp } from '../store/AppContext';
import { fmtDateTime } from '../lib/format';
import { deriveLockNotifications } from '../lib/notifications';
import { ensurePushRegistration, getPushPermission, requestPushPermission, type PushPermissionState } from '../lib/pushNotifications';
import { kvGet, kvSet } from '../lib/storage';
import { Btn, EmptyState, centeredContent } from '../components/ui';
import { BottomNav } from '../components/AppShell';
import { TokenLogo } from '../components/TokenLogo';

const READ_DERIVED_KEY = 'stelix_read_derived_notifications_v1';

interface Row {
  id: string;
  title: string;
  body: string;
  at: number;
  read: boolean;
  derived: boolean;
  /** Token the row is about (derived lock alerts only — stored
   *  notifications carry no token identity, so they keep the bell). */
  chainId?: string;
  tokenAddress?: string;
  tokenSymbol?: string;
}

export default function Notifications() {
  const { notifications, markNotificationsRead, locks, tokens, settings, address } = useApp();
  const insets = useSafeAreaInsets();

  const [readDerived, setReadDerived] = useState<string[]>([]);
  // Push permission — asked HERE, the first time the user opens
  // Notifications, because this is where the reason is obvious ("get
  // alerts when money moves"), not on launch where it would interrupt
  // opening the wallet. The card below only shows while alerts are
  // wanted but the phone permission is not granted.
  const [permission, setPermission] = useState<PushPermissionState | null>(null);
  const [permBusy, setPermBusy] = useState(false);
  const [permMsg, setPermMsg] = useState('');
  const pushPlatform = Platform.OS === 'android' ? 'android' : Platform.OS === 'ios' ? 'ios' : 'web';

  useEffect(() => {
    let alive = true;
    void getPushPermission().then((p) => {
      if (alive) setPermission(p);
    });
    return () => {
      alive = false;
    };
  }, []);

  async function enablePush() {
    if (permBusy) return;
    setPermBusy(true);
    setPermMsg('');
    const next = await requestPushPermission();
    setPermission(next);
    if (next === 'granted') {
      await ensurePushRegistration({ walletAddress: address, platform: pushPlatform, enabled: true });
      setPermMsg('Notifications are on — you will get alerts when money moves.');
    } else if (next === 'denied') {
      setPermMsg('Notifications are off in your phone settings. Turn them on there to get alerts.');
    } else {
      setPermMsg('Notifications were not turned on.');
    }
    setPermBusy(false);
  }

  useEffect(() => {
    void kvGet(READ_DERIVED_KEY).then((raw) => {
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw) as string[];
        if (Array.isArray(parsed)) setReadDerived(parsed);
      } catch {
        // Corrupt read-state: start unread.
      }
    });
  }, []);

  const derived = useMemo(
    () =>
      deriveLockNotifications(
        locks,
        (symbol) => tokens.find((t) => t.symbol === symbol)?.price ?? null,
      ).filter((d) => settings.maturityReminders || d.kind !== 'maturity'),
    [locks, tokens, settings.maturityReminders],
  );

  const rows: Row[] = useMemo(() => {
    const stored: Row[] = notifications.map((n) => ({
      id: n.id,
      title: n.title,
      body: n.body,
      at: n.at,
      read: n.read,
      derived: false,
    }));
    const live: Row[] = derived.map((d) => ({
      id: d.id,
      title: d.title,
      body: d.body,
      at: d.at,
      read: readDerived.includes(d.id),
      derived: true,
      chainId: d.chainId,
      tokenAddress: d.tokenAddress,
      tokenSymbol: d.tokenSymbol,
    }));
    return [...stored, ...live].sort((a, b) => b.at - a.at);
  }, [notifications, derived, readDerived]);

  const unreadCount = rows.filter((r) => !r.read).length;

  const markAllRead = useCallback(() => {
    markNotificationsRead();
    const ids = derived.map((d) => d.id);
    const next = Array.from(new Set([...readDerived, ...ids]));
    setReadDerived(next);
    void kvSet(READ_DERIVED_KEY, JSON.stringify(next));
  }, [markNotificationsRead, derived, readDerived]);

  return (
    <View style={styles.shell}>
    <ScrollView style={styles.root} contentContainerStyle={[styles.inner, centeredContent, { paddingTop: 12 + insets.top, paddingBottom: 24 + insets.bottom }]}>
      <Pressable onPress={() => router.back()} hitSlop={8} accessibilityLabel="Back" style={styles.backBtn}>
        <ChevronLeft size={22} color={COLORS.text} />
      </Pressable>
      <Text style={styles.title}>Notifications</Text>
      {settings.pushEnabled && pushPlatform !== 'web' && permission !== null && permission !== 'granted' ? (
        <View style={styles.permCard}>
          <Text style={styles.permTitle}>Get alerts on your phone</Text>
          <Text style={styles.permBody}>
            Turn on notifications to get an alert when money arrives, a send or swap completes, a lock matures, or
            a target is reached — even when the app is closed.
          </Text>
          {permission === 'denied' ? (
            <Btn label="Open phone settings" variant="ghost" onPress={() => void Linking.openSettings()} />
          ) : (
            <Btn label={permBusy ? 'Asking…' : 'Turn on notifications'} onPress={() => void enablePush()} disabled={permBusy} />
          )}
          {permMsg ? <Text style={styles.permMsg}>{permMsg}</Text> : null}
        </View>
      ) : null}
      {rows.length > 0 && unreadCount > 0 ? (
        <Btn label={`Mark all read (${unreadCount})`} variant="ghost" onPress={markAllRead} style={styles.markBtn} />
      ) : null}
      {rows.length === 0 ? (
        <EmptyState
          title="No notifications yet"
          body="Target progress, maturity reminders, auto-sell results and security alerts will appear here."
        />
      ) : (
        rows.map((n) => (
          <View key={n.id} style={[styles.row, !n.read && styles.unread]}>
            {n.chainId && n.tokenAddress !== undefined && n.tokenSymbol ? (
              <TokenLogo chainId={n.chainId} address={n.tokenAddress} symbol={n.tokenSymbol} size={36} fallbackTone="light" />
            ) : (
              <View style={styles.icon}>
                <Bell size={16} color={n.read ? COLORS.textMuted : COLORS.mintDark} />
              </View>
            )}
            <View style={styles.mid}>
              <Text style={styles.nTitle}>{n.title}</Text>
              <Text style={styles.nBody}>{n.body}</Text>
              <Text style={styles.nDate}>{fmtDateTime(n.at)}</Text>
            </View>
            {!n.read && <View style={styles.dot} />}
          </View>
        ))
      )}
      <Text style={styles.note}>
        Alerts are derived from your locks and appear here when you open the app: target at 50% / 80% / 100%,
        target hit and auto-sell result, trailing-stop activation, maturity at 7 days / 1 day / 1 hour, break
        cooling-off, and security events. They also arrive on your phone when notifications are turned on above.
      </Text>
    </ScrollView>
    <BottomNav />
    </View>
  );
}

const styles = StyleSheet.create({
  backBtn: { alignSelf: 'flex-start', paddingVertical: 4 },
  permBody: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17 },
  permCard: { backgroundColor: COLORS.mintSoft, borderRadius: 12, gap: 8, marginTop: 12, padding: 12 },
  permMsg: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17 },
  permTitle: { color: COLORS.text, fontSize: 14, fontWeight: '800' },
  dot: { backgroundColor: COLORS.mint, borderRadius: 999, height: 8, width: 8 },
  icon: { alignItems: 'center', backgroundColor: COLORS.bgMuted, borderRadius: 999, height: 36, justifyContent: 'center', width: 36 },
  inner: { padding: 12 },
  markBtn: { alignSelf: 'flex-end', marginVertical: 10, minHeight: 36, paddingHorizontal: 12 },
  mid: { flex: 1 },
  nBody: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, marginTop: 2 },
  nDate: { color: COLORS.textMuted, fontSize: 11, marginTop: 4 },
  nTitle: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  note: { color: COLORS.textMuted, fontSize: 11, lineHeight: 16, marginTop: 14 },
  root: { backgroundColor: COLORS.bg, flex: 1 },
  row: {
    alignItems: 'flex-start',
    borderBottomColor: COLORS.border,
    borderBottomWidth: 1,
    flexDirection: 'row',
    gap: 10,
    paddingVertical: 12,
  },
  shell: { backgroundColor: COLORS.bg, flex: 1 },
  title: { color: COLORS.text, fontSize: 18, fontWeight: '800' },
  unread: { backgroundColor: COLORS.mintSoft, borderRadius: 12, marginHorizontal: -8, paddingHorizontal: 8 },
});
