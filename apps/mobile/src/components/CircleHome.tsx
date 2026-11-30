/**
 * Circle Home — the Circle wallet rendered exactly like the
 * custodial Home (same AppHeader, same navy portfolio card, same
 * 5-action card, same My Assets list, same bottom menu from the
 * tab bar), but scoped to Circle products only:
 *
 * - Tokens: USDC, EURC, cirBTC on Arc (plus ARC when it is
 *   enabled) — the same live list the Circle manage screen
 *   reads. No imported tokens, no other chains.
 * - Quick actions: Send (Circle USDC send), Receive (Circle
 *   address), Gateway (one balance, every chain), Bridge (send
 *   dollars anywhere), History.
 * - NO Swap, NO Vault lock, NO Add Liquidity, NO Discipline —
 *   those are custodial-vault features and the Circle wallet
 *   cannot auto-sell. The manage screen (/circle) keeps the
 *   honest "What this wallet cannot do" note.
 * - NO chain switch: the wallet is strictly Arc. The header shows
 *   a fixed Arc badge while this screen is active (see AppHeader).
 * - NO watchlist, NO hide-token long-press, NO import: the token
 *   list is the fixed Circle product list.
 *
 * Rendered by the tab Home ((tabs)/index.tsx) when the Circle
 * wallet is the active wallet. The custodial Home is untouched.
 */
import { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import {
  ArrowDownLeft,
  ArrowDownUp,
  ArrowLeftRight,
  ArrowUpRight,
  Eye,
  EyeOff,
  History,
} from 'lucide-react-native';
import { COLORS } from '../theme';
import { useApp } from '../store/AppContext';
import { useCircleWallet } from '../store/CircleWalletContext';
import { getChain } from '../lib/chains';
import { isValidEvmAddress } from '../lib/wallet';
import { fmtNum, fmtPct, fmtUsd } from '../lib/format';
import { visibleAnnouncements } from '../lib/adminSync';
import { calcPortfolioPnl, fetchBalances, sortMyAssets, type TokenBalance } from '../lib/balances';
import {
  BottomSheet,
  Btn,
  Card,
  Chip,
  EmptyState,
  ProgressBar,
  SectionTitle,
  Skeleton,
} from '../components/ui';
import { TokenRow } from '../components/TokenRow';
import { TokenLogo } from '../components/TokenLogo';
import { AppHeader } from '../components/AppShell';

const ARC = getChain('arc-mainnet');

export default function CircleHome() {
  const app = useApp();
  const { announcements, maintenance, signingBlocked, dismissAnnouncement } = app;
  const circle = useCircleWallet();
  const arcGate = app.circleArc;
  const products = app.circleProducts;
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const isWide = width >= 768;
  const [refreshing, setRefreshing] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [tokens, setTokens] = useState<TokenBalance[]>([]);
  const [loadingBalance, setLoadingBalance] = useState(false);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  // Send sheet (Circle USDC send, approved in the Circle PIN UI).
  const [sendOpen, setSendOpen] = useState(false);
  const [sendTo, setSendTo] = useState('');
  const [sendAmount, setSendAmount] = useState('');
  const [sendError, setSendError] = useState('');
  const [sendDone, setSendDone] = useState('');

  const address = circle.activeWallet?.address ?? '';
  const usdc = tokens.find((t) => t.address === '') ?? tokens.find((t) => t.symbol === 'USDC') ?? null;

  const refreshBalance = useCallback(async () => {
    if (!address) return;
    setLoadingBalance(true);
    setBalanceError(null);
    try {
      const res = await fetchBalances('arc-mainnet', address, [], undefined, arcGate, products);
      setTokens(res.tokens);
      setBalanceError(res.error);
    } catch {
      setBalanceError('Could not load the balance. Check your connection and try again.');
    } finally {
      setLoadingBalance(false);
    }
  }, [address, arcGate, products]);

  useEffect(() => {
    if (!address) return;
    void refreshBalance();
    void circle.refreshUnifiedBalance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address]);

  // Refresh on every return to Home, like the custodial Home's
  // focus-driven lists — a send approved elsewhere shows here
  // when the user comes back.
  useFocusEffect(
    useCallback(() => {
      if (!address) return;
      void refreshBalance();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [address]),
  );

  async function onRefresh() {
    setRefreshing(true);
    try {
      await refreshBalance();
      await circle.refreshUnifiedBalance();
    } finally {
      setRefreshing(false);
    }
  }

  async function handleSend() {
    setSendError('');
    setSendDone('');
    if (!isValidEvmAddress(sendTo)) {
      setSendError('That does not look like a valid recipient address.');
      return;
    }
    const amt = parseFloat(sendAmount);
    if (!(amt > 0)) {
      setSendError('Enter an amount greater than 0.');
      return;
    }
    if (usdc && amt > usdc.balance) {
      setSendError(`Insufficient balance — you have ${fmtNum(usdc.balance)} USDC on Arc.`);
      return;
    }
    try {
      await circle.sendUsdc(sendTo.trim(), amt);
      setSendDone('Sent.');
      setSendTo('');
      setSendAmount('');
      await refreshBalance();
    } catch (e) {
      // The real message: on web a send can finish without a
      // confirmable hash ("could not be confirmed — check
      // History"), which is not the same as "nothing was sent".
      setSendError(e instanceof Error ? e.message : 'Could not send. Nothing was sent.');
    }
  }

  function closeSend() {
    setSendOpen(false);
    setSendError('');
    setSendDone('');
  }

  const visible = sortMyAssets(tokens, ARC);
  const priceOf = (t: { price: number | null }) => t.price ?? 0;
  const spendable = tokens.reduce((s, t) => s + t.balance * priceOf(t), 0);
  const total = spendable;
  const pnl = calcPortfolioPnl(
    tokens.map((t) => ({
      valueUsd: t.priceUsd !== null ? t.balance * t.priceUsd : null,
      change24h: t.change24h ?? null,
    })),
  );
  const banner = visibleAnnouncements(announcements, 'arc-mainnet')[0] ?? null;
  const bal = (v: number) => (hidden ? '••••••' : fmtUsd(v));

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={[
        styles.inner,
        {
          paddingTop: 12 + insets.top,
          paddingBottom: 24 + insets.bottom,
          ...(isWide ? { maxWidth: 768, width: '100%', alignSelf: 'center' } : null),
        },
      ]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <AppHeader />

      {signingBlocked && maintenance.scope === 'wallet' ? (
        <View style={styles.maintBanner}>
          <Text style={styles.maintBannerTitle}>Maintenance is on</Text>
          <Text style={styles.maintBannerText}>
            {maintenance.message !== '' ? maintenance.message : 'Sending is paused while maintenance is in progress.'}
          </Text>
        </View>
      ) : null}

      {banner ? (
        <View style={styles.announceBanner}>
          <View style={styles.announceHead}>
            <Text style={styles.announceTitle} numberOfLines={1}>{banner.title}</Text>
            <Pressable onPress={() => dismissAnnouncement(banner.id)} hitSlop={8}>
              <Text style={styles.announceDismiss}>✕</Text>
            </Pressable>
          </View>
          <Text style={styles.announceText}>{banner.message}</Text>
        </View>
      ) : null}

      <Pressable onPress={() => router.push('/circle')}>
        <Card dark style={styles.portfolio}>
          <View style={styles.portHead}>
            <Text style={styles.portLabel}>Portfolio Balance</Text>
            <Pressable onPress={() => setHidden((h) => !h)} hitSlop={8}>
              {hidden ? <EyeOff size={16} color={COLORS.textOnNavyMuted} /> : <Eye size={16} color={COLORS.textOnNavyMuted} />}
            </Pressable>
          </View>
          <Text style={styles.balance} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{bal(total)}</Text>
          <View style={styles.pillsRow}>
            <TokenLogo chainId={ARC.id} address="" symbol={ARC.nativeSymbol} size={20} fallbackTone="light" />
            <Chip label={ARC.nativeSymbol} tone="navy" />
          </View>
          <View style={styles.divider} />
          <View style={styles.pnlRow}>
            <Text style={styles.pnlLabel}>Today's P&amp;L</Text>
            <Text
              style={[
                styles.pnlValue,
                {
                  color:
                    pnl.pnl === null
                      ? COLORS.textOnNavyMuted
                      : pnl.pnl >= 0
                        ? COLORS.mintDark
                        : COLORS.red,
                },
              ]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
            >
              {hidden
                ? '••••••'
                : pnl.pnl === null
                  ? '—'
                  : `${pnl.pnl >= 0 ? '+' : '-'}${fmtUsd(Math.abs(pnl.pnl))} (${fmtPct(pnl.pct ?? 0)})`}
            </Text>
          </View>
          <View style={styles.split}>
            <View style={styles.splitCol}>
              <Text style={styles.splitLabel}>Spendable</Text>
              <Text style={styles.splitValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{bal(spendable)}</Text>
            </View>
            <View style={styles.splitCol}>
              <Text style={styles.splitLabel}>Locked</Text>
              <Text style={[styles.splitValue, { color: COLORS.mint }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{bal(0)}</Text>
            </View>
            <Text style={styles.splitPct}>0% locked</Text>
          </View>
          <ProgressBar value={0} />
        </Card>
      </Pressable>

      <Card style={styles.actionsCard}>
        <View style={styles.actions}>
          <Action icon={<ArrowUpRight size={20} strokeWidth={2} color="#fff" />} label="Send" onPress={() => { setSendError(''); setSendDone(''); setSendOpen(true); }} />
          <View style={styles.actionDiv} />
          <Action icon={<ArrowDownLeft size={20} strokeWidth={2} color="#fff" />} label="Receive" onPress={() => router.push('/receive')} />
          <View style={styles.actionDiv} />
          <Action icon={<ArrowDownUp size={20} strokeWidth={2} color="#fff" />} label="Gateway" onPress={() => router.push({ pathname: '/circle', params: { section: 'gateway' } })} />
          <View style={styles.actionDiv} />
          <Action icon={<ArrowLeftRight size={20} strokeWidth={2} color="#fff" />} label="Bridge" onPress={() => router.push({ pathname: '/circle', params: { section: 'anywhere' } })} />
          <View style={styles.actionDiv} />
          <Action icon={<History size={20} strokeWidth={2} color="#fff" />} label="History" onPress={() => router.push('/(tabs)/history')} />
        </View>
      </Card>

      <SectionTitle
        title="My Assets"
        right={
          <Btn label="Manage" onPress={() => router.push('/circle')} style={styles.manageBtn} />
        }
      />
      {loadingBalance && tokens.length === 0 ? (
        <View>
          <Skeleton height={30} width={150} />
          <View style={styles.skelGap} />
          <Skeleton height={30} width={150} />
        </View>
      ) : visible.length === 0 ? (
        <EmptyState
          title="No tokens yet"
          body="Receive USDC on Arc to see your Circle wallet here."
          actionLabel="Receive"
          onAction={() => router.push('/receive')}
        />
      ) : (
        visible.map((t) => (
          <TokenRow
            key={`${t.chainId}:${t.address || t.symbol}`}
            token={t}
            onPress={() => router.push('/circle')}
          />
        ))
      )}
      {balanceError && tokens.length > 0 ? <Text style={styles.error}>{balanceError}</Text> : null}

      <BottomSheet visible={sendOpen} onClose={closeSend} title="Send USDC on Arc">
        <Text style={styles.sheetText}>
          Sends from your Circle wallet. You approve the transfer with your Circle PIN — nothing is sent until you approve it.
        </Text>
        <Text style={styles.label}>RECIPIENT ADDRESS</Text>
        <TextInput
          style={styles.input}
          value={sendTo}
          onChangeText={setSendTo}
          placeholder="0x…"
          placeholderTextColor={COLORS.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Text style={styles.label}>AMOUNT (USDC)</Text>
        <TextInput
          style={styles.input}
          value={sendAmount}
          onChangeText={setSendAmount}
          placeholder="0.00"
          placeholderTextColor={COLORS.textMuted}
          keyboardType="decimal-pad"
        />
        {usdc ? <Text style={styles.hint}>Available: {fmtNum(usdc.balance)} USDC</Text> : null}
        {sendError ? <Text style={styles.warn}>{sendError}</Text> : null}
        {sendDone ? <Text style={styles.ok}>{sendDone}</Text> : null}
        <View style={styles.sheetBtns}>
          <Btn label="Cancel" variant="ghost" onPress={closeSend} style={styles.sheetBtn} />
          <Btn
            label={circle.busy ? 'Waiting for approval…' : 'Send'}
            onPress={() => void handleSend()}
            disabled={circle.busy || !sendTo || !sendAmount}
            loading={circle.busy}
            style={styles.sheetBtn}
          />
        </View>
      </BottomSheet>
    </ScrollView>
  );
}

function Action({ icon, label, onPress }: { icon: React.ReactNode; label: string; onPress: () => void }) {
  return (
    <Pressable style={styles.action} onPress={onPress}>
      <View style={styles.actionIcon}>{icon}</View>
      <Text style={styles.actionLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: 'center', flex: 1, gap: 6, minWidth: 0 },
  actionDiv: { backgroundColor: COLORS.border, height: 40, width: 1 },
  actionIcon: {
    alignItems: 'center',
    backgroundColor: COLORS.navy,
    borderRadius: 12,
    height: 44,
    justifyContent: 'center',
    width: 44,
  },
  actionLabel: { color: COLORS.text, fontSize: 12, fontWeight: '700' },
  actions: { alignItems: 'center', flexDirection: 'row' },
  actionsCard: { marginTop: 12, paddingVertical: 14 },
  announceBanner: {
    backgroundColor: '#EFF6FF',
    borderColor: '#BFDBFE',
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 12,
    padding: 12,
  },
  announceDismiss: { color: COLORS.textMuted, fontSize: 14, fontWeight: '700', paddingHorizontal: 4 },
  announceHead: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  announceText: { color: COLORS.text, fontSize: 13, lineHeight: 18, marginTop: 4 },
  announceTitle: { color: COLORS.navy, flex: 1, fontSize: 14, fontWeight: '800' },
  balance: { color: '#fff', fontSize: 30, fontWeight: '800', marginTop: 2 },
  divider: { backgroundColor: COLORS.navySoft, height: 1, marginVertical: 10 },
  error: { color: COLORS.red, fontSize: 12, lineHeight: 17, marginTop: 10 },
  hint: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, marginTop: 6 },
  inner: { padding: 12 },
  input: {
    borderColor: COLORS.border,
    borderRadius: 12,
    borderWidth: 1,
    color: COLORS.text,
    fontSize: 14,
    marginTop: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  label: { color: COLORS.textMuted, fontSize: 11, fontWeight: '700', letterSpacing: 0.5, marginTop: 12 },
  maintBanner: {
    backgroundColor: '#FEF3C7',
    borderColor: '#FDE68A',
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 12,
    padding: 12,
  },
  maintBannerText: { color: '#92400E', fontSize: 13, lineHeight: 18, marginTop: 4 },
  maintBannerTitle: { color: '#92400E', fontSize: 14, fontWeight: '800' },
  manageBtn: { minHeight: 32, paddingHorizontal: 12 },
  ok: { color: COLORS.mintDark, fontSize: 12, lineHeight: 17, marginTop: 8 },
  pillsRow: { alignItems: 'center', flexDirection: 'row', gap: 6, marginTop: 8 },
  pnlLabel: { color: COLORS.textOnNavyMuted, fontSize: 12, fontWeight: '700' },
  pnlRow: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  pnlValue: { fontSize: 14, fontWeight: '800' },
  portHead: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  portLabel: { color: COLORS.textOnNavyMuted, fontSize: 12, fontWeight: '700' },
  portfolio: { padding: 14 },
  root: { backgroundColor: COLORS.bg, flex: 1 },
  sheetBtn: { flex: 1 },
  sheetBtns: { flexDirection: 'row', gap: 10, marginTop: 16 },
  sheetText: { color: COLORS.text, fontSize: 14, lineHeight: 20 },
  skelGap: { height: 10 },
  split: { alignItems: 'center', flexDirection: 'row', gap: 12, marginBottom: 8, marginTop: 10 },
  splitCol: { flex: 1, minWidth: 0 },
  splitLabel: { color: COLORS.textOnNavyMuted, fontSize: 11 },
  splitPct: { color: COLORS.textOnNavyMuted, fontSize: 11, fontWeight: '700' },
  splitValue: { color: '#fff', fontSize: 14, fontWeight: '800', marginTop: 2 },
  warn: { color: COLORS.red, fontSize: 12, lineHeight: 17, marginTop: 8 },
});
