/** Screen 15 — Transaction History: centred title + live-source sub,
 *  refresh icon. Each row shows the token's real logo (same resolution
 *  as the rest of the app — registry / factory / Trust Wallet /
 *  DexScreener) with a plain neutral circle when no logo exists — never
 *  a letter, never a broken image — plus the chain badge beside the
 *  kind, with the same short chain labels as Discover. Amount
 *  right-aligned, date below. Spam hidden by default. Empty state:
 *  "No transactions yet".
 *
 *  History is keyless and never asks the user for anything: Blockscout
 *  v2 on Arc / Ethereum / Base, the public-RPC Transfer-log scan on
 *  BNB / Polygon, and the stored explorer key only as an optional
 *  enhancement when one is already set. Refresh re-fetches balances,
 *  locks AND history from the store, so the spinner means new on-chain
 *  data, not a timer. */
import { useCallback, useEffect, useState } from 'react';
import { Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { RefreshCw } from 'lucide-react-native';
import { COLORS } from '../../theme';
import { useApp } from '../../store/AppContext';
import { useCircleWalletOptional } from '../../store/CircleWalletContext';
import { isCircleWalletKind } from '../../lib/activeWalletKind';
import { fmtNum, shortAddress } from '../../lib/format';
import { fetchHistory, filterHistory, historyRowStatus, type TxRecord } from '../../lib/history';
import { discoverChainLabel } from '../../lib/discover';
import { trustWalletNativeLogoUrl } from '../../lib/tokenLogos';
import { useTokenLogo } from '../../components/TokenLogo';
import { AppHeader } from '../../components/AppShell';
import { EmptyState } from '../../components/ui';
import type { ChainConfig } from '../../lib/chains';

/** Token logo for a History row: the resolved logo when one exists,
 *  otherwise a plain neutral circle. Deliberately NOT the TokenLogo
 *  component — its letter fallback would read like a logo, and a
 *  missing logo here must stay a quiet placeholder. A remote image
 *  that fails to load falls back to the same placeholder, never a
 *  broken image. */
function HistoryTokenIcon({ chainId, address }: { chainId: string; address: string }) {
  const { uri } = useTokenLogo(chainId, address);
  // The URL that failed to load, if any. Derived (not an effect): a
  // new URL is never "failed" just because an old one was.
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const failed = uri !== null && failedUri === uri;
  if (uri && !failed) {
    return (
      <Image
        source={{ uri }}
        style={styles.tokenIcon}
        onError={() => setFailedUri(uri)}
        accessibilityLabel="Token logo"
      />
    );
  }
  return <View style={[styles.tokenIcon, styles.tokenPlaceholder]} accessibilityLabel="Token logo" />;
}

/** One History row: token logo, kind + chain badge, counterparty,
 *  amount and date/status. A component (not an inline map callback)
 *  because the logo hook is per-row. */
function HistoryRow({ t, availableChains }: { t: TxRecord; availableChains: ChainConfig[] }) {
  const received = t.kind === 'received' || t.kind === 'autosell' || t.kind === 'unlock' || t.kind === 'break' || t.kind === 'claim';
  const label =
    t.kind === 'received'
      ? 'Token Received'
      : t.kind === 'sent'
        ? 'Token Sent'
        : t.kind === 'swap'
          ? 'Swap'
          : t.kind === 'lock'
            ? 'Locked'
            : t.kind === 'unlock'
              ? 'Unlocked'
              : t.kind === 'break'
                ? 'Lock broken'
                : t.kind === 'claim'
                  ? 'Claimed'
                  : t.kind === 'approve'
                    ? 'Approved'
                    : t.kind === 'autosell'
                      ? 'Target hit — auto-sold'
                      : 'Transaction';
  const party = t.counterparty ? `${received ? 'From' : 'To'} ${shortAddress(t.counterparty, 4)}` : (t.note ?? '');
  const date = t.at > 0 ? new Date(t.at).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—';
  // Confirmed rows show their date. Pending / failed / unknown
  // rows show their state instead, so a stuck or dropped tx
  // never reads as a plain confirmed row.
  const rowStatus = historyRowStatus(t.status);
  const statusStyle =
    rowStatus.tone === 'wait' ? styles.statusPending : rowStatus.tone === 'bad' ? styles.statusFailed : styles.statusUnknown;
  // Same short chain labels as Discover (BNB, Arc — never a
  // network-type word), with the chain's icon when one exists.
  const chainLabel = discoverChainLabel({ chainId: t.chainId, address: t.tokenAddress ?? '' }, availableChains);
  const chainLogoUrl = trustWalletNativeLogoUrl(t.chainId);
  return (
    <Pressable
      style={styles.row}
      onPress={() => router.push({ pathname: '/tx/[hash]', params: { hash: t.hash, chainId: t.chainId } })}
    >
      <HistoryTokenIcon chainId={t.chainId} address={t.tokenAddress ?? ''} />
      <View style={styles.mid}>
        <View style={styles.kindRow}>
          <Text style={styles.kind} numberOfLines={1}>{label}</Text>
          <View style={styles.chainBadge} accessibilityLabel={`On ${chainLabel}`}>
            {chainLogoUrl ? <Image source={{ uri: chainLogoUrl }} style={styles.chainBadgeIcon} /> : null}
            <Text style={styles.chainBadgeText} numberOfLines={1}>{chainLabel}</Text>
          </View>
        </View>
        <Text style={styles.party} numberOfLines={1}>{party}</Text>
      </View>
      <View style={styles.right}>
        <Text
          style={[styles.amount, { color: received ? COLORS.mintDark : COLORS.text }]}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.85}
        >
          {received ? '+' : '-'}
          {fmtNum(t.amount, 4)} {t.token}
        </Text>
        <Text style={[styles.date, t.status !== 'confirmed' ? statusStyle : null]}>
          {t.status === 'confirmed' ? date : rowStatus.label}
        </Text>
      </View>
    </Pressable>
  );
}

export default function History() {
  const { history, allHistory, historyError, historyNotice, historySettings, rpcNodes, availableChains, showDust, setShowDust, refreshAll, settings, activeWalletKind } = useApp();
  const circle = useCircleWalletOptional();
  /** Circle wallet active: this tab shows the Circle wallet's Arc
   *  history (same on-chain fetch as the store's, for the Circle
   *  address) instead of the custodial wallet's. */
  const isCircle = isCircleWalletKind(activeWalletKind) && circle?.activeWallet != null;
  const circleAddress = circle?.activeWallet?.address ?? '';
  const [circleAllTxs, setCircleAllTxs] = useState<TxRecord[]>([]);
  const [circleError, setCircleError] = useState<string | null>(null);
  const [circleNotice, setCircleNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const isWide = width >= 768;

  const loadCircleHistory = useCallback(async (forceRefresh = false) => {
    if (!circleAddress) return;
    try {
      const res = await fetchHistory('arc-mainnet', circleAddress, {
        historySettings,
        rpcNodes,
        forceRefresh,
      });
      setCircleAllTxs(res.txs);
      setCircleError(res.error);
      setCircleNotice(res.notice);
    } catch (e) {
      setCircleError(e instanceof Error ? e.message : String(e));
    }
  }, [circleAddress, historySettings, rpcNodes]);

  useEffect(() => {
    if (!isCircle) return;
    void loadCircleHistory();
  }, [isCircle, loadCircleHistory]);

  // The store already hides spam in `history` unless showDust is on —
  // the old screen kept its own local toggle over the already-filtered
  // list, so the spam count was always 0 and the toggle never appeared.
  // The count comes from the unfiltered list and the toggle drives the
  // store, so it actually reveals the hidden transfers. The Circle
  // branch filters its own list with the same rule.
  const circleHistory = filterHistory(circleAllTxs, { showDust: showDust || !settings.hideSpam });
  const list = isCircle ? circleHistory : history;
  const spamCount = isCircle
    ? circleAllTxs.filter((t) => t.isSpam).length
    : allHistory.filter((t) => t.isSpam).length;
  const shownError = isCircle ? circleError : historyError;
  const shownNotice = isCircle ? circleNotice : historyNotice;

  // Real refresh: re-fetches balances, locks AND history from the store
  // (refreshAll), so the spinner means new on-chain data, not a timer.
  async function onRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      if (isCircle) await loadCircleHistory(true);
      else await refreshAll();
    } finally {
      setRefreshing(false);
    }
  }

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
      <View style={styles.head}>
        <View style={styles.headSide} />
        <View style={styles.headMid}>
          <Text style={styles.title} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>
            Transaction History
          </Text>
          <Text style={styles.sub}>
            {historySettings.mode === 'local' ? 'Your activity in this app' : 'Live on-chain data'}
          </Text>
        </View>
        <Pressable onPress={() => void onRefresh()} style={styles.headSide} hitSlop={8} accessibilityLabel="Refresh history">
          <RefreshCw size={18} color={COLORS.text} />
        </Pressable>
      </View>

      {shownError ? <Text style={styles.error}>{shownError}</Text> : null}
      {!shownError && shownNotice ? <Text style={styles.notice}>{shownNotice}</Text> : null}

      {list.length === 0 ? (
        <EmptyState
          title="No transactions yet"
          body={
            shownError
              ? 'Your past activity could not be loaded. Pull to refresh to try again — anything you send, swap or lock in the app will appear here.'
              : shownNotice
                ? 'Your recent activity in this app will appear here once you send, swap or lock something. Pull to refresh to try loading past activity again.'
                : isCircle
                  ? 'Sends and receives on Arc will appear here.'
                  : 'Sends, receives, swaps and lock events will appear here.'
          }
        />
      ) : (
        list.map((t) => <HistoryRow key={t.id} t={t} availableChains={availableChains} />)
      )}

      {spamCount > 0 && (
        <Pressable onPress={() => setShowDust(!showDust)}>
          <Text style={styles.spamToggle}>
            {showDust ? 'Hide spam transfers' : `Show spam (${spamCount} hidden)`}
          </Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  amount: { fontSize: 13, fontWeight: '700', textAlign: 'right' },
  date: { color: COLORS.textMuted, fontSize: 12, marginTop: 2, textAlign: 'right' },
  error: { color: COLORS.red, fontSize: 12, lineHeight: 17, marginTop: 10 },
  notice: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, marginTop: 10 },
  head: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  headMid: { alignItems: 'center', flex: 1, minWidth: 0 },
  headSide: { alignItems: 'center', width: 32 },
  inner: { padding: 12 },
  kind: { color: COLORS.text, flexShrink: 1, fontSize: 14, fontWeight: '700' },
  kindRow: { alignItems: 'center', flexDirection: 'row', gap: 6 },
  chainBadge: {
    alignItems: 'center',
    backgroundColor: COLORS.bgMuted,
    borderRadius: 999,
    flexDirection: 'row',
    flexShrink: 0,
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  chainBadgeIcon: { borderRadius: 6, height: 12, width: 12 },
  chainBadgeText: { color: COLORS.textMuted, fontSize: 10, fontWeight: '700' },
  tokenIcon: { backgroundColor: COLORS.bgMuted, borderRadius: 20, height: 40, width: 40 },
  tokenPlaceholder: { borderColor: COLORS.border, borderWidth: 1 },
  mid: { flex: 1, minWidth: 0 },
  party: { color: COLORS.textMuted, fontSize: 12, marginTop: 2 },
  right: { alignItems: 'flex-end', flexShrink: 1, minWidth: 0 },
  root: { backgroundColor: COLORS.bg, flex: 1 },
  row: {
    alignItems: 'center',
    borderBottomColor: COLORS.border,
    borderBottomWidth: 1,
    flexDirection: 'row',
    gap: 12,
    paddingVertical: 12,
  },
  spamToggle: { color: COLORS.textMuted, fontSize: 12, fontWeight: '700', marginTop: 14, textAlign: 'center' },
  statusFailed: { color: COLORS.red, fontWeight: '700' },
  statusPending: { color: COLORS.amber, fontWeight: '700' },
  statusUnknown: { color: COLORS.textMuted, fontWeight: '700' },
  sub: { color: COLORS.textMuted, fontSize: 11, marginTop: 2 },
  title: { color: COLORS.text, fontSize: 18, fontWeight: '800' },
});
