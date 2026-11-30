/** AppShell — shared chrome for every wallet screen: the AppHeader
 *  (wallet pill left, chain pill right, exactly like Home's topRow)
 *  and the BottomNav (the same 5 tabs as the native tab bar, for the
 *  stack screens that sit outside the tab navigator).
 *
 *  Tab-group screens render AppHeader only (the native tab bar already
 *  shows there). Stack screens render AppHeader with showBack plus
 *  BottomNav at the bottom. The header scrolls with the screen's
 *  content, exactly like Home's topRow does today — the screen's own
 *  `paddingTop: 12 + insets.top` still clears the status bar. */
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, usePathname } from 'expo-router';
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  History,
  Home,
  Settings as SettingsIcon,
  User,
  X,
} from 'lucide-react-native';
import * as Clipboard from 'expo-clipboard';
import { COLORS } from '../theme';
import { useApp } from '../store/AppContext';
import { useCircleWalletOptional } from '../store/CircleWalletContext';
import { getChain, getChainDisplayName } from '../lib/chains';
import { trustWalletNativeLogoUrl } from '../lib/tokenLogos';
import { shortAddress } from '../lib/format';
import { BottomSheet, NetworkSheet } from './ui';
import { TabIcon } from './TabIcon';
import { TokenLogo } from './TokenLogo';

/** Wallet pill + chain pill. With showBack, a back chevron sits at the
 *  left (stack screens) — the screen's own back button is removed so
 *  there is only one. The chain pill opens the existing NetworkSheet;
 *  the wallet pill opens the Wallets sheet (same rows as Home).
 *
 *  Active-wallet aware: when the Circle wallet is the active wallet
 *  the pill shows the Circle address with the Arc logo, and the chain
 *  pill becomes a fixed Arc badge — the Circle wallet is strictly
 *  Arc, so there is no chain picker for it. The Wallets sheet lists
 *  the custodial wallets and the Circle wallet together; tapping a
 *  row switches the whole app (Home, header, tabs) to that wallet. */
export function AppHeader({ showBack }: { showBack?: boolean }) {
  const { address, wallets, activeWalletId, activeWalletKind, setActiveWalletKind, switchWallet, removeWallet, chain, availableChains } = useApp();
  const pathname = usePathname();
  /** Outside the tab group a wallet switch lands back on Home, where
   *  the newly active wallet is shown; inside the tabs the screens
   *  re-render in place. */
  const inTabs = pathname === '/' || pathname === '/(tabs)' || pathname.startsWith('/(tabs)/');
  /** Circle (Arc) wallet, if its provider is mounted — shown as its
   *  own row in the Wallets sheet below, with the Arc logo. It is
   *  Arc-only and has no chain switch of its own. The row (and its
   *  footer line) show only once a Circle wallet actually exists on
   *  this device: the provider is always mounted, so its mere
   *  presence says nothing — gate on the wallet itself. */
  const circle = useCircleWalletOptional();
  const hasCircleWallet = circle?.activeWallet != null;
  /** While the kind is 'circle' but the persisted Circle wallet list
   *  has not loaded yet, the wallet is unknown — the header must not
   *  show the custodial address (or the chain picker) for a moment
   *  before the Circle wallet settles in. The address pill shows the
   *  empty state and the chain pill already shows the fixed Arc
   *  badge: the kind is known, only the wallet list is still
   *  loading. A 'circle' kind whose list loads with no wallet falls
   *  back to the custodial wallet below, never a blank forever. */
  const circleWalletsLoading =
    activeWalletKind === 'circle' && circle != null && !circle.walletsLoaded;
  /** The Circle wallet is the active wallet only when the kind says
   *  so AND a Circle wallet actually exists on this device — a
   *  'circle' kind with no wallet yet falls back to the custodial
   *  wallet instead of showing an empty address. */
  const isCircleActive = activeWalletKind === 'circle' && hasCircleWallet;
  const circleAddress = circle?.activeWallet?.address ?? '';
  const displayAddress = isCircleActive && circleAddress ? circleAddress : circleWalletsLoading ? '' : address;
  const arc = getChain('arc-mainnet');
  const { width } = useWindowDimensions();
  const isNarrow = width < 360;
  const [netOpen, setNetOpen] = useState(false);
  const [walletsOpen, setWalletsOpen] = useState(false);
  /** Two-tap remove in the Wallets sheet: first tap arms the confirm,
   *  second tap removes. Inline (never Alert.alert — a no-op on web). */
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  return (
    <>
      <View style={styles.topRow}>
        {showBack ? (
          <Pressable onPress={() => router.back()} hitSlop={8} accessibilityLabel="Back" style={styles.backBtn}>
            <ChevronLeft size={22} color={COLORS.text} />
          </Pressable>
        ) : null}
        <Pressable style={styles.addrPill} onPress={() => setWalletsOpen(true)}>
          {isCircleActive ? (
            <TokenLogo chainId="arc-mainnet" address="" symbol="USDC" size={24} fallbackTone="light" logoUrl={trustWalletNativeLogoUrl(arc.id) ?? undefined} />
          ) : (
            <View style={styles.addrAvatar}>
              <User size={14} color="#fff" />
            </View>
          )}
          <Text style={styles.addrText} numberOfLines={1}>
            {displayAddress ? shortAddress(displayAddress, isNarrow ? 4 : 6) : 'No wallet yet'}
          </Text>
          <ChevronDown size={14} color={COLORS.textMuted} />
        </Pressable>
        {(isCircleActive || circleWalletsLoading) ? (
          <View style={styles.netPill}>
            {/* Circle wallet: strictly Arc, no chain switch — the pill
                is a fixed Arc badge (no press, no chevron), never a
                picker. Shown as soon as the kind is 'circle', even
                while the wallet list is still loading. */}
            <TokenLogo chainId={arc.id} address="" symbol={arc.nativeSymbol} size={20} fallbackTone="light" logoUrl={trustWalletNativeLogoUrl(arc.id) ?? undefined} />
            <Text style={styles.netText} numberOfLines={1}>{getChainDisplayName(arc, availableChains)}</Text>
          </View>
        ) : (
          <Pressable style={styles.netPill} onPress={() => setNetOpen(true)}>
            {/* Chain pill shows the CHAIN logo, never the native-token
                logo: on Arc the native asset is USDC, so resolving the
                native token falls back to the USDC "$" image. The Trust
                Wallet chain info logo is passed directly (no resolve,
                no cache) — navy circle, white A on Arc. */}
            <TokenLogo chainId={chain.id} address="" symbol={chain.nativeSymbol} size={20} fallbackTone="light" logoUrl={trustWalletNativeLogoUrl(chain.id) ?? undefined} />
            <Text style={styles.netText} numberOfLines={1}>{getChainDisplayName(chain, availableChains)}</Text>
            <ChevronDown size={14} color={COLORS.textMuted} />
          </Pressable>
        )}
      </View>

      <NetworkSheet visible={netOpen} onClose={() => setNetOpen(false)} />

      <BottomSheet visible={walletsOpen} onClose={() => { setWalletsOpen(false); setConfirmRemoveId(null); }} title="Wallets">
        {wallets.map((w, i) => {
          const isActive = activeWalletKind === 'custodial' && w.id === activeWalletId;
          const confirming = confirmRemoveId === w.id;
          return (
            <View key={w.id} style={styles.walletRow}>
              <Pressable
                style={styles.walletRowMain}
                onPress={async () => {
                  if (isActive) {
                    await Clipboard.setStringAsync(w.address);
                  } else {
                    await switchWallet(w.id);
                    if (!inTabs) router.replace('/(tabs)');
                  }
                  setWalletsOpen(false);
                }}
              >
                <View style={styles.walletIcon}>
                  <User size={16} color="#fff" />
                </View>
                <View style={styles.walletMid}>
                  <Text style={styles.walletName}>{w.name ?? `Wallet ${i + 1}`}</Text>
                  <Text style={styles.walletAddr}>{shortAddress(w.address)}</Text>
                </View>
                {isActive ? <Check size={16} color={COLORS.mintDark} /> : null}
              </Pressable>
              {wallets.length > 1 ? (
                <Pressable
                  hitSlop={8}
                  style={styles.walletRemoveBtn}
                  onPress={async () => {
                    if (!confirming) {
                      setConfirmRemoveId(w.id);
                      return;
                    }
                    setConfirmRemoveId(null);
                    await removeWallet(w.id);
                  }}
                >
                  {confirming ? (
                    <Text style={styles.walletRemoveConfirm}>Remove?</Text>
                  ) : (
                    <X size={16} color={COLORS.textMuted} />
                  )}
                </Pressable>
              ) : null}
            </View>
          );
        })}
        {/* Circle wallet (Arc only) — held alongside the wallets
            above, and switched to like one: tapping it makes the
            Circle wallet the active wallet (Home, header and tabs
            all follow it); tapping it while active copies its
            address, like the custodial rows. Shown only when a
            Circle wallet exists on this device (see hasCircleWallet).
            It has no chain switch and never leaves Arc. */}
        {hasCircleWallet ? (
          <View style={styles.walletRow}>
            <Pressable
              style={styles.walletRowMain}
              onPress={async () => {
                if (isCircleActive && circleAddress) {
                  await Clipboard.setStringAsync(circleAddress);
                } else {
                  setActiveWalletKind('circle');
                  if (!inTabs) router.replace('/(tabs)');
                }
                setWalletsOpen(false);
              }}
            >
              <TokenLogo chainId="arc-mainnet" address="" symbol="USDC" size={36} fallbackTone="light" />
              <View style={styles.walletMid}>
                <Text style={styles.walletName}>Circle wallet</Text>
                <Text style={styles.walletAddr}>
                  {circle?.activeWallet ? shortAddress(circle.activeWallet.address) : 'Arc only'}
                </Text>
              </View>
              {isCircleActive ? <Check size={16} color={COLORS.mintDark} /> : <ChevronRight size={16} color={COLORS.textMuted} />}
            </Pressable>
          </View>
        ) : null}
        <Pressable
          style={styles.walletRow}
          onPress={() => {
            setWalletsOpen(false);
            router.push('/wallet-setup');
          }}
        >
          <View style={styles.walletAdd}>
            <Text style={styles.walletAddText}>+</Text>
          </View>
          <Text style={styles.walletName}>Import / Create wallet</Text>
          <ChevronRight size={16} color={COLORS.textMuted} />
        </Pressable>
        <Text style={styles.sheetHint}>Tap a wallet to switch to it. Tap the active wallet to copy its address.</Text>
        <Text style={styles.sheetHint}>All your wallets stay saved on this device. Removing a wallet deletes it from this device — back up its seed phrase first.</Text>
        {hasCircleWallet ? (
          <Text style={styles.sheetHint}>The Circle wallet is Arc only and has no seed phrase.</Text>
        ) : null}
      </BottomSheet>
    </>
  );
}

const TABS = [
  { label: 'Home', route: '/(tabs)', icon: Home },
  { label: 'Bridge', route: '/(tabs)/bridge', icon: ArrowLeftRight },
  { label: 'Discover', route: '/(tabs)/discover', icon: Compass },
  { label: 'History', route: '/(tabs)/history', icon: History },
  { label: 'Settings', route: '/(tabs)/settings', icon: SettingsIcon },
] as const;

/** Bottom nav for stack screens — the same 5 tabs, icons, labels,
 *  colours and height (64 + safe-area insets) as the native tab bar
 *  in (tabs)/_layout.tsx. Icons go through the shared TabIcon (solid
 *  navy pill on the active tab), so the nav never changes its look
 *  between tab and stack screens. Highlights the current route. */
export function BottomNav() {
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  // usePathname keeps the group segment ("/(tabs)/bridge"); strip it so
  // the match works whatever form the router reports.
  const norm = pathname.replace(/\/\([^)]+\)/g, '') || '/';

  return (
    <View style={[styles.nav, { height: 64 + insets.bottom, paddingBottom: 6 + insets.bottom }]}>
      {TABS.map(({ label, route, icon: Icon }) => {
        const active = norm === route.replace('/(tabs)', '') || (label === 'Home' && norm === '/');
        const color = active ? COLORS.navy : COLORS.textMuted;
        return (
          <Pressable
            key={label}
            style={styles.navTab}
            onPress={() => {
              if (!active) router.push(route);
            }}
            accessibilityState={{ selected: active }}
            accessibilityLabel={label}
          >
            <TabIcon icon={Icon} active={active} />
            <Text style={[styles.navLabel, { color }]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  addrAvatar: {
    alignItems: 'center',
    backgroundColor: COLORS.navy,
    borderRadius: 999,
    height: 24,
    justifyContent: 'center',
    width: 24,
  },
  addrPill: {
    alignItems: 'center',
    borderColor: COLORS.border,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: 'row',
    flexShrink: 1,
    gap: 6,
    minWidth: 0,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  addrText: { color: COLORS.text, flexShrink: 1, fontSize: 12, fontWeight: '700' },
  backBtn: { alignItems: 'center', justifyContent: 'center' },
  nav: {
    alignSelf: 'center',
    backgroundColor: '#fff',
    borderTopColor: COLORS.border,
    borderTopWidth: 1,
    elevation: 10,
    flexDirection: 'row',
    maxWidth: 720,
    shadowColor: '#0B1220',
    shadowOffset: { height: -6, width: 0 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    width: '100%',
  },
  navLabel: { fontSize: 11, fontWeight: '700', marginTop: 2 },
  navTab: { alignItems: 'center', flex: 1, justifyContent: 'center' },
  netPill: {
    alignItems: 'center',
    borderColor: COLORS.border,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: 'row',
    flexShrink: 1,
    gap: 6,
    minWidth: 0,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  netText: { color: COLORS.text, flexShrink: 1, fontSize: 12, fontWeight: '700' },
  sheetHint: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, marginTop: 8 },
  topRow: { alignItems: 'center', flexDirection: 'row', gap: 8, justifyContent: 'space-between', marginBottom: 12 },
  walletAdd: {
    alignItems: 'center',
    borderColor: COLORS.border,
    borderRadius: 999,
    borderWidth: 1,
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
  walletAddText: { color: COLORS.text, fontSize: 18, fontWeight: '700' },
  walletAddr: { color: COLORS.textMuted, fontSize: 12, marginTop: 2 },
  walletIcon: {
    alignItems: 'center',
    backgroundColor: COLORS.navy,
    borderRadius: 999,
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
  walletMid: { flex: 1 },
  walletName: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  walletRemoveBtn: { alignItems: 'center', justifyContent: 'center', padding: 4 },
  walletRemoveConfirm: { color: COLORS.red, fontSize: 13, fontWeight: '700' },
  walletRow: {
    alignItems: 'center',
    borderColor: COLORS.border,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 10,
    marginTop: 8,
    padding: 10,
  },
  walletRowMain: { alignItems: 'center', flex: 1, flexDirection: 'row', gap: 10 },
});
