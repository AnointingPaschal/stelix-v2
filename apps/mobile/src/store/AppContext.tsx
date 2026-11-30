/**
 * LIVE app state — wallet, balances, locks, history, settings.
 * Backed by SecureStore-encrypted wallet + on-chain reads + live price
 * APIs. No placeholder data: a new wallet starts with an empty token list,
 * $0.00, no locks and no history until real on-chain data exists.
 * Locks are read from StelixVault via getUserLocksOnChain when deployed;
 * otherwise the list is empty with vaultNote set to the not-deployed
 * message (see lib/chains.ts / lib/vault.ts).
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState as RNAppState } from 'react-native';
import { ACTIVE_CHAINS, CHAINS, DEFAULT_CHAIN, VAULT_NOT_DEPLOYED_MESSAGE, isChainUsable, type ChainConfig } from '../lib/chains';
import { mergeAdminChains } from '../lib/adminChains';
import {
  ADMIN_POLL_INTERVAL_MS,
  resolveModeChange,
  fetchAdminSync,
  filterChainsByMode,
  loadLastGoodSync,
  loadPersistedAdminChainState,
  loadPersistedNetworkMode,
  maintenanceBlocksApp as maintenanceBlocksAppFn,
  maintenanceBlocksSigning,
  mergeWithPersistedState,
  resolveEffectiveFees,
  MAINTENANCE_OFF,
  DEFAULT_HISTORY_SETTINGS,
  type AdminAnnouncement,
  type AdminAppConfig,
  type AdminSyncData,
  type AdminTokenEntry,
  type EffectiveFees,
  type HistorySettings,
  type MaintenanceState,
  type NetworkMode,
  type RpcNodeEntry,
} from '../lib/adminSync';
import { balanceCacheKey, defaultRowsForChain, fetchBalances, instantTokensForChain, loadBalanceCache, loadImportedTokens, migrateImportedTokensForWallet, rowsBelongToChain, saveBalanceCache, type TokenBalance } from '../lib/balances';
import { CIRCLE_ARC_GATE_OFF, CIRCLE_USYC_YIELD_GATE_OFF, type CircleArcGate, type CircleUsycYieldGate } from '../lib/circleTokens';
import { CIRCLE_PRODUCTS_ALL_ON, type CircleProducts } from '../lib/circleProducts';
import { fetchHistory, filterHistory, type TxRecord } from '../lib/history';
import { listLocalTxs } from '../lib/localHistory';
import {
  checkLockAlerts,
  detectIncomingReceives,
  fireActivityAlert,
  loadBalanceSnapshot,
  registerAlertSink,
  saveBalanceSnapshot,
  snapshotFromBalances,
  type ActivityAlert,
} from '../lib/activityAlerts';
import { showLocalAlert } from '../lib/pushNotifications';
import { getUserLocksOnChain, lockedByToken, mapChainLockToBullLock, type BullLock } from '../lib/vault';
import {
  getActiveWalletMeta,
  listWallets,
  removeWallet as removeStoredWallet,
  setActiveWalletId as setStoredActiveWalletId,
  type WalletMeta,
} from '../lib/wallet';
import { ACTIVE_WALLET_KIND_KEY, parseActiveWalletKind, type ActiveWalletKind } from '../lib/activeWalletKind';
import { kvGet, kvSet } from '../lib/storage';
import { parseStoredSettings, SETTINGS_KEY, type AppSettings } from '../lib/settings';
import {
  getRunningVersion,
  isNewerVersion,
  shouldShowUpdate,
  UPDATE_LAST_SHOWN_KEY,
  type AppUpdate,
} from '../lib/appUpdate';
import UpdateModal from '../components/UpdateModal';

/** Re-exported for screens that type against the store's settings. */
export type { AppSettings };

export interface AppNotification {
  id: string;
  title: string;
  body: string;
  at: number;
  read: boolean;
  kind: 'target' | 'maturity' | 'autosell' | 'security' | 'info';
}

export interface DisciplineStats {
  score: number;
  streakDays: number;
  lockedRatio: number;
  totalAutoSoldUsd: number;
  locksCompleted: number;
  locksBroken: number;
  monthLockedUsd: number;
  monthAutoSoldUsd: number;
}

export const EMPTY_DISCIPLINE: DisciplineStats = {
  score: 0,
  streakDays: 0,
  lockedRatio: 0,
  totalAutoSoldUsd: 0,
  locksCompleted: 0,
  locksBroken: 0,
  monthLockedUsd: 0,
  monthAutoSoldUsd: 0,
};

/** Discipline stats derived from REAL locks only (all zero when no locks). */
export function disciplineFromLocks(locks: BullLock[], lockedUsd: number, totalUsd: number): DisciplineStats {
  const completed = locks.filter((l) => l.status === 'completed' || l.status === 'matured').length;
  const broken = locks.filter((l) => l.status === 'broken').length;
  const lockedRatio = totalUsd > 0 ? lockedUsd / totalUsd : 0;
  const total = completed + broken;
  const completion = total === 0 ? 0 : completed / total;
  // Streak / monthly totals have no on-chain source yet — 0 until a
  // keeper/admin feed provides them; never invented.
  const score = Math.round(Math.min(100, Math.max(0, lockedRatio * 40 + completion * 30)));
  return {
    score,
    streakDays: 0,
    lockedRatio,
    totalAutoSoldUsd: 0,
    locksCompleted: completed,
    locksBroken: broken,
    monthLockedUsd: 0,
    monthAutoSoldUsd: 0,
  };
}

interface AppState {
  onboarded: boolean;
  unlocked: boolean;
  address: string;
  /** Every wallet saved on this device, oldest first ("Wallet 1" is the
   *  first wallet ever created/imported here). Creating or importing a
   *  wallet adds to this list — it never replaces another wallet. */
  wallets: WalletMeta[];
  /** Id of the active wallet (see lib/wallet.ts walletIdFor). */
  activeWalletId: string | null;
  /** Which wallet the Home screen and header show: the custodial
   *  wallet (default) or the Circle wallet (Arc only, no chain
   *  switch). Persisted — the app reopens on the wallet the user
   *  was last using. */
  activeWalletKind: ActiveWalletKind;
  /** Switch the Home screen and header between the custodial wallet
   *  and the Circle wallet. Switching to a custodial wallet via
   *  switchWallet also sets this to 'custodial'. */
  setActiveWalletKind: (kind: ActiveWalletKind) => void;
  /** Switch to another saved wallet (balances, locks, history and
   *  signing follow it). */
  switchWallet: (id: string) => Promise<void>;
  /** Delete a wallet from this device (the caller must warn about the
   *  seed-phrase backup first). Switches to another wallet, or back to
   *  onboarding when none remain. */
  removeWallet: (id: string) => Promise<void>;
  /** Re-read the saved wallets from storage (after create/import). */
  refreshWallets: () => Promise<void>;
  /** Solana address derived from the same mnemonic ('' when none — e.g.
   *  wallets imported from a raw private key). Used for Solana balances
   *  and history; the EVM address is meaningless on Solana. */
  solanaAddress: string;
  /** Address for the active chain (Solana address on Solana, EVM address
   *  everywhere else) — what Receive shows and what balances/history
   *  are fetched for. */
  chainAddress: string;
  chain: ChainConfig;
  /** All chains the picker may show: built-in registry merged with the
   *  admin registry (admin-added chains appear here after a refresh, no
   *  rebuild; built-ins are the fallback when the admin API is down). */
  availableChains: ChainConfig[];
  refreshChains: () => Promise<void>;
  /** Live admin sync (live polling, not push — see refreshAdmin). */
  refreshAdmin: () => Promise<void>;
  /** Effective fee config: the admin's published fees when one exists,
   *  otherwise the local defaults with source 'default' (the UI must say
   *  so — a hardcoded fee never silently overrides an admin edit). */
  adminFees: EffectiveFees;
  /** Unexpired public announcements from the admin (audience 'all' or a
   *  chain slug); the Home screen filters by chain + dismissals. */
  announcements: AdminAnnouncement[];
  /** Latest signed app config, or null when none is published yet. */
  appConfig: AdminAppConfig | null;
  /** Token/DEX registry entries (verified/allow list). */
  adminTokens: AdminTokenEntry[];
  /** True once at least one admin sync has succeeded; the import screen
   *  only shows "not in the registry" once this is true. */
  adminTokensSynced: boolean;
  /** Maintenance mode from the admin. */
  maintenance: MaintenanceState;
  /** True while maintenance is on (either scope): signing is blocked. */
  signingBlocked: boolean;
  /** True while maintenance is on with scope 'all': the whole wallet is
   *  behind a maintenance screen. */
  maintenanceBlocksApp: boolean;
  /** Wall-clock time of the last successful admin sync, or null. */
  adminLastSyncAt: number | null;
  /** Monotonic sync version from the server, or null before first sync. */
  adminSyncVersion: number | null;
  /** Global network mode from the server: 'testnet' | 'mainnet' | null
   *  (never set = all networks). The server is the source of truth —
   *  the wallet's network picker cannot override it. */
  networkMode: NetworkMode;
  /** True while a signing modal is open (a transaction flow is in
   *  progress). A mode flip during this time is deferred until
   *  the flow finishes or is cancelled — never mid-transaction. */
  transactionActive: boolean;
  setTransactionActive: (v: boolean) => void;
  dismissAnnouncement: (id: number) => void;
  tokens: TokenBalance[];
  locks: BullLock[];
  history: TxRecord[];
  /** Unfiltered history (spam included) — the History screen needs the
   *  real spam count for its Show-spam toggle; `history` above is the
   *  filtered view the rest of the app reads. */
  allHistory: TxRecord[];
  notifications: AppNotification[];
  settings: AppSettings;
  discipline: DisciplineStats;
  /** Live-data loading / error state (never hidden behind sample data). */
  loading: boolean;
  /** True once the stored-wallet check has finished (or timed out). Until
   *  then the root layout shows the splash — never a blank white page. */
  hydrated: boolean;
  error: string | null;
  balancesError: string | null;
  historyError: string | null;
  /** Plain-language note when past activity could only be partly
   *  loaded — the History screen shows this instead of a bare empty
   *  list. Null when history loaded fully. */
  historyNotice: string | null;
  /** Admin History controls from /api/sync (mode, RPC endpoint,
   *  on-device cache). Defaults until the first sync serves them. */
  historySettings: HistorySettings;
  /** Admin-managed RPC nodes from /api/sync (RPC Nodes page).
   *  Tried first for on-chain history, in the admin's order. */
  rpcNodes: RpcNodeEntry[];
  /** ARC gate for the Circle wallet from /api/sync (admin-controlled,
   *  default OFF — see lib/circleTokens.ts). The custodial Arc assets
   *  view lists ARC only when this is on with a valid address. */
  circleArc: CircleArcGate;
  /** USYC yield gate for the Circle wallet from /api/sync
   *  (admin-controlled, default OFF — see lib/circleTokens.ts). The
   *  Circle screen shows the yield section only when this is on, and
   *  the section's content is the honest unavailable state. */
  circleUsycYield: CircleUsycYieldGate;
  /** Circle product switches from /api/sync (Admin → Circle
   *  Products — see lib/circleProducts.ts). A switched-off product
   *  is hidden / disabled in the app within one poll (~45s). */
  circleProducts: CircleProducts;
  /** Vault deployment note for the active chain, or null when deployed. */
  vaultNote: string | null;
  /** Dust/spam transfers hidden by default; toggle reveals them. */
  showDust: boolean;
  setOnboarded: (v: boolean) => void;
  setUnlocked: (v: boolean) => void;
  setAddress: (a: string) => void;
  setChain: (c: ChainConfig) => void;
  addLock: (l: BullLock) => void;
  updateLock: (l: BullLock) => void;
  addTx: (t: TxRecord) => void;
  /** Add one alert to the in-app Notifications feed (deduped by id,
   *  newest first, capped at 100). Used by the activity-alert sink. */
  addNotification: (n: Omit<AppNotification, 'read'>) => void;
  markNotificationsRead: () => void;
  updateSettings: (p: Partial<AppSettings>) => void;
  setShowDust: (v: boolean) => void;
  refreshBalances: () => Promise<void>;
  refreshLocks: () => Promise<void>;
  refreshAll: () => Promise<void>;
  /** Resets live state to empty (used by the settings wipe flow). */
  resetState: () => void;
}

const Ctx = createContext<AppState | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [onboarded, setOnboarded] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [address, setAddress] = useState('');
  const [wallets, setWallets] = useState<WalletMeta[]>([]);
  const [activeWalletId, setActiveWalletIdState] = useState<string | null>(null);
  /** Which wallet the Home screen and header show. 'custodial' is
   *  the default and the only value before the user ever picks the
   *  Circle wallet — a fresh install never opens on Circle. */
  const [activeWalletKind, setActiveWalletKindState] = useState<ActiveWalletKind>('custodial');
  const setActiveWalletKind = useCallback((kind: ActiveWalletKind) => {
    setActiveWalletKindState(kind);
    void kvSet(ACTIVE_WALLET_KIND_KEY, kind);
  }, []);
  const [solanaAddress, setSolanaAddress] = useState('');
  const [chain, setChainState] = useState<ChainConfig>(DEFAULT_CHAIN);
  const [availableChains, setAvailableChains] = useState<ChainConfig[]>(ACTIVE_CHAINS);
  const [adminFees, setAdminFees] = useState<EffectiveFees>(() => resolveEffectiveFees(null, null));
  const [announcements, setAnnouncements] = useState<AdminAnnouncement[]>([]);
  const [appConfig, setAppConfig] = useState<AdminAppConfig | null>(null);
  const [adminTokens, setAdminTokens] = useState<AdminTokenEntry[]>([]);
  const [adminTokensSynced, setAdminTokensSynced] = useState(false);
  const [historySettings, setHistorySettings] = useState<HistorySettings>(DEFAULT_HISTORY_SETTINGS);
  // Admin-managed RPC nodes (RPC Nodes page, served in /api/sync).
  // The list is saved with the last-good sync payload on-device, so
  // the wallet keeps using its nodes while the admin API is down.
  const [rpcNodes, setRpcNodes] = useState<RpcNodeEntry[]>([]);
  const [circleArc, setCircleArc] = useState<CircleArcGate>(CIRCLE_ARC_GATE_OFF);
  const [circleUsycYield, setCircleUsycYield] = useState<CircleUsycYieldGate>(CIRCLE_USYC_YIELD_GATE_OFF);
  const [circleProducts, setCircleProducts] = useState<CircleProducts>(CIRCLE_PRODUCTS_ALL_ON);
  const [maintenance, setMaintenance] = useState<MaintenanceState>(MAINTENANCE_OFF);
  const [adminLastSyncAt, setAdminLastSyncAt] = useState<number | null>(null);
  const [adminSyncVersion, setAdminSyncVersion] = useState<number | null>(null);
  const [dismissedIds, setDismissedIds] = useState<number[]>([]);
  const [networkMode, setNetworkMode] = useState<NetworkMode>(null);
  const [appUpdate, setAppUpdate] = useState<AppUpdate | null>(null);
  const [transactionActive, setTransactionActiveState] = useState(false);
  const chainRef = useRef(chain);
  useEffect(() => {
    chainRef.current = chain;
  }, [chain]);
  /** Same ref pattern as chainRef: the staleness guards in
   *  refreshBalances / refreshLocks / refreshHistory compare the
   *  chain + wallet a refresh started for against the live ones. */
  const addressRef = useRef(address);
  useEffect(() => {
    addressRef.current = address;
  }, [address]);
  /** Same ref pattern as chainRef/addressRef: setChain (empty deps)
   *  and the chain-change effect (narrow deps, so an admin sync must
   *  not re-trigger a full refresh) read the latest registry without
   *  re-subscribing — the switch paint needs the registry rows for
   *  the default-rows fallback. */
  const adminTokensRef = useRef<AdminTokenEntry[]>([]);
  useEffect(() => {
    adminTokensRef.current = adminTokens;
  }, [adminTokens]);
  const adminSyncVersionRef = useRef<number | null>(null);
  const networkModeRef = useRef<NetworkMode>(null);
  const pendingModeRef = useRef<NetworkMode>(null);
  const transactionActiveRef = useRef(false);
  const lastMergedRef = useRef<ChainConfig[] | null>(null);
  /** Last-known assets per wallet + chain: switching chains shows the
   *  cached list instantly while the live refresh runs in the background,
   *  so My Assets never sits empty waiting on RPC + price reads. */
  const balancesCacheRef = useRef(new Map<string, TokenBalance[]>());
  /** Previous lock list, for status-transition alerts
   *  (see lib/activityAlerts.ts checkLockAlerts). */
  const prevLocksRef = useRef<BullLock[] | null>(null);
  const setTransactionActive = useCallback((v: boolean) => {
    transactionActiveRef.current = v;
    setTransactionActiveState(v);
  }, []);

  /**
   * App update prompt — on each new admin sync, if the sync carries a
   * release newer than the running version, show the update modal per
   * the throttle (at most once per 24h unless forced; see
   * lib/appUpdate.ts). Fire-and-forget: a failure here must never break
   * the sync. Dismissing records the show time, so the prompt stays
   * quiet for 24h.
   */
  const maybeShowUpdate = useCallback(async (latest: AppUpdate | null) => {
    if (!latest) return;
    try {
      const running = await getRunningVersion();
      if (!isNewerVersion(running, latest.version)) return;
      const raw = await kvGet(UPDATE_LAST_SHOWN_KEY);
      const lastShown = raw !== null && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
      if (!shouldShowUpdate(running, latest, lastShown)) return;
      setAppUpdate(latest);
    } catch {
      // Never break the sync over the update prompt.
    }
  }, []);

  const dismissUpdate = useCallback(() => {
    void kvSet(UPDATE_LAST_SHOWN_KEY, String(Date.now()));
    setAppUpdate(null);
  }, []);

  /**
   * Apply one parsed /api/sync payload (live or last-good cached) to
   * state: merged chains, fees, announcements, config, token
   * registry, maintenance, and the admin network mode (with the
   * mid-transaction deferral). The caller owns the version check and
   * the last-sync timestamp; this only applies the payload.
   */
  const applySyncData = useCallback((data: AdminSyncData) => {
    adminSyncVersionRef.current = data.version;
    setAdminSyncVersion(data.version);
    const merged = mergeAdminChains(CHAINS, data.chains, { deletedIds: data.deletedIds });
    lastMergedRef.current = merged;
    setAdminFees(resolveEffectiveFees(data.fees, data.feeVersion));
    setAnnouncements(data.announcements);
    setAppConfig(data.config);
    setAdminTokens(data.tokens);
    setAdminTokensSynced(true);
    setMaintenance(data.maintenance);
    // Admin History controls (mode / RPC endpoint / cache). Missing
    // fields already fell back to defaults in the sync parser, so an
    // older payload can never blank the screen.
    setHistorySettings(data.history ?? DEFAULT_HISTORY_SETTINGS);
    // Admin RPC nodes (RPC Nodes page): tried first for on-chain
    // history, in the order the admin set them. Missing in an older
    // payload parses as an empty list — the built-in RPCs apply.
    setRpcNodes(data.rpcNodes ?? []);
    // ARC gate (Circle tokens): missing fields already fell back to
    // OFF in the sync parser, so an older payload never lists ARC.
    setCircleArc(data.circleArc ?? CIRCLE_ARC_GATE_OFF);
    // USYC yield gate (Circle wallet): missing fields already fell
    // back to OFF in the sync parser, so an older payload never
    // shows the yield section.
    setCircleUsycYield(data.circleUsycYield ?? CIRCLE_USYC_YIELD_GATE_OFF);
    // Circle product switches (Circle Products page): missing fields
    // already fell back to all-on (USYC / ARC keep their OFF
    // defaults) in the sync parser.
    setCircleProducts(data.circleProducts ?? CIRCLE_PRODUCTS_ALL_ON);
    void maybeShowUpdate(data.appUpdate);
    // Network mode (admin-controlled testnet/mainnet switch). A flip
    // while a transaction is in progress is DEFERRED — the mode and
    // the chain switch wait until the flow finishes or is cancelled
    // (see the transactionActive effect below); the user is never
    // switched mid-transaction.
    const decision = resolveModeChange({
      currentMode: networkModeRef.current,
      nextMode: data.networkMode,
      transactionActive: transactionActiveRef.current,
      chains: merged,
      currentChain: chainRef.current,
    });
    if (decision.deferred) {
      pendingModeRef.current = data.networkMode;
      setAvailableChains(filterChainsByMode(merged, networkModeRef.current));
      return;
    }
    pendingModeRef.current = null;
    const effectiveMode = data.networkMode;
    const visible = filterChainsByMode(merged, effectiveMode);
    setAvailableChains(visible);
    if (effectiveMode !== networkModeRef.current) {
      networkModeRef.current = effectiveMode;
      setNetworkMode(effectiveMode);
    }
    if (decision.chain) {
      setChainState(decision.chain);
    } else {
      // If the chain the user is on was deleted, disabled, or marked
      // coming-soon, move them to the default chain instead of
      // leaving them on a dead chain. A coming-soon chain is never a
      // fallback target either — the fallback is always a usable
      // chain (Arc Mainnet, the default, when nothing else fits).
      const current = chainRef.current;
      if (!visible.some((c) => c.id === current.id && isChainUsable(c))) {
        const fallback = visible.find((c) => c.isDefault && isChainUsable(c)) ?? visible.find(isChainUsable) ?? DEFAULT_CHAIN;
        if (fallback.id !== current.id) setChainState(fallback);
      }
    }
  }, [maybeShowUpdate]);

  /**
   * Live admin sync — LIVE POLLING, not push. One GET /api/sync carries
   * chains (+ tombstones), fees, announcements, signed config, token
   * registry and maintenance, plus the server's monotonic version; state
   * is only re-applied when the version changes, so an admin edit lands
   * within one poll interval (~45s).
   *
   * On ANY fetch failure the last-good sync payload is re-applied
   * (chains, fees, tokens, mode — the full last synced state), so
   * the app still opens with the admin's chains instead of bare
   * built-ins. Only when no sync was ever saved do the persisted
   * tombstones / disabled ids apply on top of the built-ins: a chain
   * the admin deleted or disabled stays gone while the API is down
   * and is never resurrected from the fallback.
   */
  const refreshAdmin = useCallback(async () => {
    let data: AdminSyncData | null = null;
    try {
      data = await fetchAdminSync();
    } catch {
      data = null;
    }
    if (data) {
      if (data.version === adminSyncVersionRef.current) return;
      setAdminLastSyncAt(Date.now());
      applySyncData(data);
      return;
    }
    // API down: re-apply the full last-good sync when one exists.
    try {
      const lastGood = await loadLastGoodSync();
      if (lastGood && lastGood.version !== adminSyncVersionRef.current) {
        applySyncData(lastGood);
        return;
      }
    } catch {
      // Fall through to the tombstone-only fallback below.
    }
    // No last-good sync (never synced): keep last-known
    // fees/announcements/config/maintenance, but still apply the
    // persisted tombstones / disabled ids.
    try {
      const persisted = await loadPersistedAdminChainState();
      if (persisted.deletedIds.length > 0 || persisted.disabledIds.length > 0) {
        const merged = mergeWithPersistedState(CHAINS, persisted);
        lastMergedRef.current = merged;
        const visible = filterChainsByMode(merged, networkModeRef.current);
        setAvailableChains(visible);
        const current = chainRef.current;
        if (!visible.some((c) => c.id === current.id && isChainUsable(c))) {
          const fallback = visible.find((c) => c.isDefault && isChainUsable(c)) ?? visible.find(isChainUsable) ?? DEFAULT_CHAIN;
          if (fallback.id !== current.id) setChainState(fallback);
        }
      }
    } catch {
      // Persistence read failed — keep the current chain list as-is.
    }
  }, [applySyncData]);

  /** Manual refresh / network-picker open: same sync, now. */
  const refreshChains = useCallback(async () => {
    adminSyncVersionRef.current = null; // force re-apply even if the version is unchanged
    await refreshAdmin();
  }, [refreshAdmin]);

  // Initial sync on launch.
  useEffect(() => {
    void refreshAdmin();
  }, [refreshAdmin]);

  // Restore the last-seen admin network mode (persisted across restarts)
  // so the mode chip is correct before the first sync lands.
  useEffect(() => {
    void (async () => {
      const mode = await loadPersistedNetworkMode();
      networkModeRef.current = mode;
      setNetworkMode(mode);
    })();
  }, []);

  // A mode flip deferred mid-transaction applies once the transaction
  // flow ends: force a fresh sync (version check bypassed) so the
  // decision runs with transactionActive false.
  useEffect(() => {
    if (!transactionActive && pendingModeRef.current !== null && pendingModeRef.current !== networkModeRef.current) {
      pendingModeRef.current = null;
      adminSyncVersionRef.current = null;
      void refreshAdmin();
    } else if (!transactionActive) {
      pendingModeRef.current = null;
    }
  }, [transactionActive, refreshAdmin]);

  // Live polling while the app is open: every ADMIN_POLL_INTERVAL_MS,
  // skipped while backgrounded. Foregrounding triggers an immediate sync
  // (see the AppState listener below).
  const appActiveRef = useRef(true);
  useEffect(() => {
    const timer = setInterval(() => {
      if (appActiveRef.current) void refreshAdmin();
    }, ADMIN_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refreshAdmin]);

  // Dismissed announcement ids, persisted so a dismissed banner stays dismissed.
  const DISMISSED_ANNOUNCEMENTS_KEY = 'stelix.admin.dismissedAnnouncements.v1';
  useEffect(() => {
    void (async () => {
      try {
        const raw = await kvGet(DISMISSED_ANNOUNCEMENTS_KEY);
        if (raw) {
          const parsed: unknown = JSON.parse(raw);
          if (Array.isArray(parsed)) setDismissedIds(parsed.filter((x): x is number => typeof x === 'number'));
        }
      } catch {
        // Keep an empty dismissal list.
      }
    })();
  }, []);
  const dismissAnnouncement = useCallback(
    (id: number) => {
      setDismissedIds((prev) => {
        if (prev.includes(id)) return prev;
        const next = [...prev, id];
        void kvSet(DISMISSED_ANNOUNCEMENTS_KEY, JSON.stringify(next));
        return next;
      });
    },
    [],
  );
  const visibleAnnouncements = useMemo(
    () => announcements.filter((a) => !dismissedIds.includes(a.id)),
    [announcements, dismissedIds],
  );
  const [tokens, setTokens] = useState<TokenBalance[]>([]);
  const [locks, setLocks] = useState<BullLock[]>([]);
  const [allHistory, setAllHistory] = useState<TxRecord[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [loading, setLoading] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [balancesError, setBalancesError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyNotice, setHistoryNotice] = useState<string | null>(null);
  const [vaultNote, setVaultNote] = useState<string | null>(VAULT_NOT_DEPLOYED_MESSAGE);
  const [showDust, setShowDust] = useState(false);
  const [settings, setSettings] = useState<AppSettings>({
    biometrics: true,
    autoLockMinutes: 1,
    hideSpam: true,
    maturityReminders: true,
    pushEnabled: true,
  });

  const history = useMemo(
    () => filterHistory(allHistory, { showDust: showDust || !settings.hideSpam }),
    [allHistory, showDust, settings.hideSpam],
  );

  const discipline = useMemo(() => {
    const totalUsd = tokens.reduce((s, t) => s + (t.priceUsd !== null ? t.balance * t.priceUsd : 0), 0);
    const lockedUsd = tokens.reduce((s, t) => s + (t.priceUsd !== null ? t.locked * t.priceUsd : 0), 0);
    return disciplineFromLocks(locks, lockedUsd, totalUsd);
  }, [locks, tokens]);

  /** Address for the active chain: the derived Solana address on
   *  Solana, the EVM address on EVM chains, and '' on Pi (no Pi wallet
   *  yet — Pi can never be the active chain, and an empty address
   *  makes the balance/history fetches no-op instead of reading the
   *  EVM address on the wrong chain). */
  const chainAddress = chain.kind === 'solana' ? solanaAddress : chain.kind === 'evm' ? address : '';

  const refreshBalances = useCallback(async () => {
    if (!chainAddress) return;
    setLoading(true);
    try {
      const imported = await loadImportedTokens(address);
      // Registry tokens for this chain ride along: every admin-registered
      // token appears in My Assets, in the admin's order, verified badge
      // when the admin marked it verified.
      const registry = adminTokens.map((t) => ({
        chainId: t.chainId,
        address: t.address,
        symbol: t.symbol,
        decimals: t.decimals,
        logoUrl: t.logoUrl,
        verified: t.verified,
        sortOrder: t.sortOrder,
        // Hidden rows ride along so fetchBalances can exclude them —
        // the filter lives in balances.ts, not here.
        hidden: t.hidden,
      }));
      const res = await fetchBalances(chain.id, chainAddress, imported, registry, circleArc, circleProducts);
      // Stale-refresh guard: a slow fetch for the previous chain (or
      // wallet) resolving AFTER the user switched must never overwrite
      // the new chain's assets — without this, the old chain's rows
      // replaced the new chain's on screen and the cache-write effect
      // then filed them under the new chain's key, so the next switch
      // showed the wrong chain's assets "instantly" and the user
      // waited for the live refresh to fix it.
      if (chainRef.current.id !== chain.id || addressRef.current !== address) return;
      // A failed read must never blank My Assets: when the fetch
      // errored and returned no rows (the native balance read failed
      // — an RPC timeout on a slow connection), keep the painted rows
      // (known defaults / last-known cache) and surface the error
      // instead. The list is never empty while the refresh runs, and
      // it must not end up empty because the refresh failed — the
      // first load showed USDC + STX, later loads showed "No tokens
      // yet" after exactly this overwrite. The Circle provider's
      // refreshWallets already follows the same rule (a failed refresh
      // keeps the last-known list).
      if (res.error && res.tokens.length === 0) {
        setBalancesError(res.error);
        setError(res.error);
        return;
      }
      // Balances come back with locked: 0 (the RPC layer does not know
      // about locks) — keep the locked figures refreshLocks filled in,
      // or a balance refresh would silently zero the Locked split.
      setTokens((prev) => {
        const locked = new Map(prev.map((t) => [`${t.chainId}:${t.symbol}`, t.locked]));
        return res.tokens.map((t) => ({
          ...t,
          locked: locked.get(`${t.chainId}:${t.symbol}`) ?? 0,
        }));
      });
      setBalancesError(res.error);
      if (res.error) setError(res.error);
      // Incoming-receive detection: compare the fresh balances with
      // the last snapshot for this wallet+chain. A balance that grew
      // with no local tx to explain it is money that arrived — alert
      // once per increase. Never breaks the refresh: every step here
      // is guarded, and balances are already on screen above.
      try {
        const prevSnapshot = await loadBalanceSnapshot(chainAddress, chain.id);
        const localTxs = await listLocalTxs(chainAddress, chain.id);
        const alerts = detectIncomingReceives(prevSnapshot, res.tokens, localTxs);
        for (const alert of alerts) void fireActivityAlert(alert);
        await saveBalanceSnapshot(chainAddress, chain.id, snapshotFromBalances(res.tokens));
      } catch {
        // Detection is best-effort; a missed snapshot just means the
        // next refresh compares against an older one.
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setBalancesError(msg);
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [chainAddress, chain.id, address, adminTokens, circleArc, circleProducts]);

  const refreshLocks = useCallback(async () => {
    if (!address) return;
    try {
      // Pass the merged chain's vault address: a vault registered in
      // Contract Studio takes effect here on the next admin sync.
      const res = await getUserLocksOnChain(chain.id, address, chain.vaultContract);
      // Same stale-refresh guard as refreshBalances (see above): a
      // slow lock read for the previous chain must not clear or
      // rewrite the new chain's locks.
      if (chainRef.current.id !== chain.id || addressRef.current !== address) return;
      setVaultNote(res.deployed ? null : res.note);
      if (!res.deployed) {
        setLocks([]);
        // No vault on this chain means nothing is locked: clear any
        // stale `locked` figures instead of showing phantom locks.
        setTokens((prev) => (prev.some((t) => t.locked > 0) ? prev.map((t) => ({ ...t, locked: 0 })) : prev));
        return;
      }
      const mapped = res.locks.map((l) => {
        const token = tokens.find((t) => t.address.toLowerCase() === l.token.toLowerCase());
        return mapChainLockToBullLock(l, token?.decimals ?? 18, token?.symbol ?? '');
      });
      setLocks(mapped);
      // Lock alerts: maturity / target hit / auto-sell / break, from
      // the fresh list vs the previous one. Dedupe keys make a restart
      // safe — an alert already fired never fires again.
      try {
        const alerts = checkLockAlerts(prevLocksRef.current, mapped, Date.now(), {
          maturityReminders: settingsRef.current.maturityReminders,
        });
        prevLocksRef.current = mapped;
        for (const alert of alerts) void fireActivityAlert(alert);
      } catch {
        // Best-effort; locks are already on screen above.
      }
      // Fill each token's `locked` from the on-chain locks, so Home's
      // Spendable / Locked split, the Discipline locked ratio, Send's
      // spendable check and the TokenRow lock icon all use real figures
      // instead of the always-0 placeholder this used to be.
      const locked = lockedByToken(mapped);
      setTokens((prev) =>
        prev.map((t) => ({ ...t, locked: locked[`${t.chainId}:${t.symbol}`] ?? 0 })),
      );
    } catch {
      if (chainRef.current.id !== chain.id || addressRef.current !== address) return;
      setVaultNote('Could not load your locks right now. Try again.');
      setLocks([]);
    }
  }, [address, chain.id, chain.vaultContract, tokens]);

  const refreshHistory = useCallback(async (forceRefresh = false) => {
    if (!chainAddress) return;
    try {
      // The log-scan fallback is wallet-centric (topic-filtered by
      // the wallet address, any token), so the token list is passed
      // along for callers that still use it — the scan itself finds
      // transfers of burned / sold-out / never-imported tokens too.
      const tokenAddresses = tokens
        .filter((t) => t.chainId === chain.id && t.address)
        .map((t) => t.address);
      const res = await fetchHistory(chain.id, chainAddress, {
        tokenAddresses,
        historySettings,
        rpcNodes,
        forceRefresh,
      });
      // Same stale-refresh guard as refreshBalances (see above).
      if (chainRef.current.id !== chain.id || addressRef.current !== address) return;
      setAllHistory(res.txs);
      setHistoryError(res.error);
      setHistoryNotice(res.notice);
    } catch (e) {
      setHistoryError(e instanceof Error ? e.message : String(e));
    }
  }, [chainAddress, chain.id, address, tokens, historySettings, rpcNodes]);

  const refreshAll = useCallback(async () => {
    // Pull-to-refresh refreshes balances/locks/history AND the admin
    // sync, so an admin edit shows immediately on demand. History is
    // force-refreshed: an explicit refresh bypasses a fresh on-device
    // cache copy.
    await Promise.all([refreshBalances(), refreshLocks(), refreshHistory(true), refreshAdmin()]);
  }, [refreshBalances, refreshLocks, refreshHistory, refreshAdmin]);

  // On launch: load every saved wallet (migrating the old single-wallet
  // keys once) and surface the active wallet's address (locked until the
  // user unlocks with the session password). The SecureStore read is
  // async — until it resolves the root layout shows the splash, so the
  // user never sees a blank white page on first load / reload.
  // Settings are loaded here too (kv: AsyncStorage on native,
  // localStorage on web) — the old code kept them in memory only, so
  // every restart reset the biometrics / auto-lock / spam toggles.
  useEffect(() => {
    let cancelled = false;
    // Safety net: never hold the splash longer than 5s even if storage hangs.
    const fallback = setTimeout(() => {
      if (!cancelled) setHydrated(true);
    }, 5000);
    void (async () => {
      try {
        const stored = await kvGet(SETTINGS_KEY);
        if (!cancelled && stored) setSettings(parseStoredSettings(stored));
        // Which wallet the user was last using (custodial by default
        // — an unknown or missing value never opens on Circle).
        const kindRaw = await kvGet(ACTIVE_WALLET_KIND_KEY);
        if (!cancelled) setActiveWalletKindState(parseActiveWalletKind(kindRaw));
        const metas = await listWallets();
        if (!cancelled && metas.length > 0) {
          const active = await getActiveWalletMeta();
          if (active) {
            setWallets(metas);
            setActiveWalletIdState(active.id);
            setAddress(active.address);
            setSolanaAddress(active.solanaAddress ?? '');
            setOnboarded(true);
            // The old device-wide imported-token list belongs to this
            // wallet — move it onto the wallet's own list once.
            // (The old Arc testnet/mainnet re-attribution migration
            // is gone: there is no hardcoded testnet RPC to check
            // against any more. A legacy 'arc' import row only
            // reappears if the admin serves an 'arc' chain again,
            // and it is then matched by id to that synced chain.)
            await migrateImportedTokensForWallet(active.address);
          }
        }
      } finally {
        if (!cancelled) setHydrated(true);
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(fallback);
    };
  }, []);

  // Auto-lock: when the app goes to the background, note the time; on
  // return, lock the wallet if it was away longer than the Auto-Lock
  // Timer (0 = lock immediately on background). The old setting only
  // changed a label — nothing ever enforced it.
  const unlockedRef = useRef(unlocked);
  const settingsRef = useRef(settings);
  // Synced in effects, not during render: the AppState listener below
  // reads the latest values without re-subscribing on every render.
  useEffect(() => {
    unlockedRef.current = unlocked;
  }, [unlocked]);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);
  useEffect(() => {
    let backgroundedAt: number | null = null;
    const sub = RNAppState.addEventListener('change', (state) => {
      if (state === 'background') {
        appActiveRef.current = false;
        backgroundedAt = Date.now();
        if (settingsRef.current.autoLockMinutes === 0 && unlockedRef.current) {
          setUnlocked(false);
        }
      } else if (state === 'active') {
        appActiveRef.current = true;
        // Foreground: sync the admin state immediately (live polling) —
        // an edit made while the app was backgrounded shows at once.
        void refreshAdmin();
        if (backgroundedAt !== null && unlockedRef.current) {
          const mins = settingsRef.current.autoLockMinutes;
          if (mins > 0 && Date.now() - backgroundedAt >= mins * 60_000) {
            setUnlocked(false);
          }
        }
        backgroundedAt = null;
      }
    });
    return () => sub.remove();
  }, [refreshAdmin]);

  // Live refresh when the wallet unlocks or the chain changes.
  useEffect(() => {
    if (unlocked && address) {
      // Show this wallet + chain's last-known assets instantly, then
      // refresh live in the background — no blank list, no waiting.
      // (The picker path in setChain below already applied these rows
      // synchronously; this is the backstop for unlock / wallet switch
      // / admin-driven chain changes, which do not go through setChain.)
      // With no cached rows the known default rows paint instead
      // (native asset + registry tokens for the chain) — the list is
      // never empty while the refresh runs, and the live rows replace
      // these in place. Clearing to [] here showed "No tokens yet"
      // for the whole fetch on every first visit to a chain.
      const cached = balancesCacheRef.current.get(balanceCacheKey(address, chain.id));
      const instant = instantTokensForChain(cached, chain.id);
      if (instant) setTokens(instant);
      else setTokens(defaultRowsForChain(chain, adminTokensRef.current));
      void refreshAll();
    } else {
      setTokens([]);
      setLocks([]);
      setAllHistory([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unlocked, address, chain.id]);

  // Keep the per-chain cache current whenever the asset list changes
  // (a fresh balance fetch, or locks filling in the locked split).
  // Guarded by rowsBelongToChain: on a chain switch this effect
  // re-runs while the token state still holds the PREVIOUS chain's
  // rows — caching those under the new chain's key poisoned the new
  // chain's cache with the old chain's assets, so the next switch
  // showed the wrong chain's rows "instantly". Only rows that
  // actually belong to the current chain are cached, under their own
  // chain id.
  // The same list is persisted to storage, so the instant cache
  // survives a restart: a chain visited before shows instantly on
  // the first switch of a fresh launch, not only after a visit this
  // session. A live refresh that drops a token (a balance that fell
  // to 0) overwrites the persisted list with the pruned one, so the
  // burned token cannot come back from the cache on a later switch.
  useEffect(() => {
    if (address && rowsBelongToChain(tokens, chain.id)) {
      balancesCacheRef.current.set(balanceCacheKey(address, tokens[0].chainId), tokens);
      void saveBalanceCache(address, tokens[0].chainId, tokens);
    }
  }, [address, chain.id, tokens]);

  // Hydrate the instant cache from storage when the wallet or the
  // chain list changes: each chain's last-known rows are loaded into
  // the in-memory cache (never overwriting a fresher in-memory entry)
  // so setChain's synchronous path can serve them on the next tap.
  // Rows are validated on load — a corrupt or wrong-chain entry is
  // ignored and that chain loads live instead.
  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    void (async () => {
      // Parallel loads: the old sequential loop awaited one storage
      // read per chain, so a fast tap after unlock could beat the
      // loop to a chain whose entry had not been reached yet and
      // miss the cache it already had on disk.
      await Promise.all(
        availableChains.map(async (c) => {
          const key = balanceCacheKey(address, c.id);
          if (balancesCacheRef.current.has(key)) return;
          const cached = await loadBalanceCache(address, c.id);
          if (!cancelled && cached) balancesCacheRef.current.set(key, cached);
        }),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [address, availableChains]);

  // Second layer behind the picker: a coming-soon or disabled chain
  // can never become the active chain, even from a stale tap or a
  // programmatic call. The picker itself only offers usable chains
  // (see lib/networkPicker.ts selectableChain).
  // The cached rows for the target chain are applied SYNCHRONOUSLY
  // here, in the same tap handler as the chain change — so the first
  // paint after the switch already shows that chain's last-known
  // assets instead of the previous chain's rows (or the known
  // default rows, when that chain has no cached rows yet) while the
  // live refresh runs in the background. Applying them in the chain-change effect
  // instead meant one paint of the old chain's assets, and — worse —
  // the cache-write effect could overwrite the target chain's cache
  // with those stale rows before the effect ran (see the
  // rowsBelongToChain guard there).
  // With no cached rows the known default rows paint instead
  // (native asset + registry tokens for the chain — see
  // defaultRowsForChain): the list is never empty while the refresh
  // runs, and the live rows replace these in place.
  const setChain = useCallback((c: ChainConfig) => {
    if (!isChainUsable(c)) return;
    const cached = balancesCacheRef.current.get(balanceCacheKey(addressRef.current, c.id));
    const instant = instantTokensForChain(cached, c.id);
    if (instant) setTokens(instant);
    else setTokens(defaultRowsForChain(c, adminTokensRef.current));
    setChainState(c);
  }, []);
  const addLock = useCallback((l: BullLock) => setLocks((prev) => [l, ...prev]), []);
  const updateLock = useCallback(
    (l: BullLock) => setLocks((prev) => prev.map((x) => (x.id === l.id ? l : x))),
    [],
  );
  const addTx = useCallback((t: TxRecord) => setAllHistory((prev) => [t, ...prev]), []);
  const addNotification = useCallback(
    (n: Omit<AppNotification, 'read'>) =>
      setNotifications((prev) =>
        prev.some((x) => x.id === n.id) ? prev : [{ ...n, read: false }, ...prev].slice(0, 100),
      ),
    [],
  );
  // Activity-alert sink: local alerts show on the phone (via
  // expo-notifications) and land in the Notifications feed. Registered
  // once; isEnabled reads the live settings through a ref so the
  // toggle takes effect immediately.
  useEffect(() => {
    registerAlertSink({
      isEnabled: () => settingsRef.current.pushEnabled,
      showLocal: (alert: ActivityAlert) => showLocalAlert(alert),
      addToFeed: (alert) =>
        addNotification({ id: alert.key, title: alert.title, body: alert.body, at: alert.at, kind: alert.kind }),
    });
    return () => registerAlertSink(null);
  }, [addNotification]);
  const markNotificationsRead = useCallback(
    () => setNotifications((prev) => prev.map((n) => ({ ...n, read: true }))),
    [],
  );
  const updateSettings = useCallback(
    (p: Partial<AppSettings>) =>
      setSettings((prev) => {
        const next = { ...prev, ...p };
        // Persisted (kv: AsyncStorage on native, localStorage on web) —
        // the write is idempotent, so a StrictMode double-invoke is harmless.
        void kvSet(SETTINGS_KEY, JSON.stringify(next));
        return next;
      }),
    [],
  );
  const resetState = useCallback(() => {
    setTokens([]);
    setLocks([]);
    setAllHistory([]);
    setNotifications([]);
    setUnlocked(false);
    setOnboarded(false);
    setAddress('');
    setSolanaAddress('');
    // Back to the custodial wallet: a wipe / empty-device reset
    // never leaves the app pointing at the Circle wallet.
    setActiveWalletKindState('custodial');
    void kvSet(ACTIVE_WALLET_KIND_KEY, 'custodial');
    setError(null);
    setBalancesError(null);
    setHistoryError(null);
    setHistoryNotice(null);
    setHistorySettings(DEFAULT_HISTORY_SETTINGS);
    setRpcNodes([]);
    setCircleArc(CIRCLE_ARC_GATE_OFF);
    setCircleUsycYield(CIRCLE_USYC_YIELD_GATE_OFF);
    setCircleProducts(CIRCLE_PRODUCTS_ALL_ON);
  }, []);

  const refreshWallets = useCallback(async () => {
    const metas = await listWallets();
    setWallets(metas);
    const active = await getActiveWalletMeta();
    if (active) {
      setActiveWalletIdState(active.id);
      setAddress(active.address);
      setSolanaAddress(active.solanaAddress ?? '');
    } else {
      setActiveWalletIdState(null);
    }
  }, []);

  const switchWallet = useCallback(async (id: string) => {
    const meta = await setStoredActiveWalletId(id);
    setActiveWalletIdState(meta.id);
    setAddress(meta.address);
    setSolanaAddress(meta.solanaAddress ?? '');
    // Switching to a custodial wallet makes the custodial wallet
    // the active one: the Home screen, header and chain switcher
    // all follow it back from the Circle wallet.
    setActiveWalletKind('custodial');
    // The [unlocked, address, chain.id] effect refreshes balances /
    // locks / history for the new wallet; imported tokens are per-wallet
    // (see refreshBalances), so nothing else needs resetting here.
  }, [setActiveWalletKind]);

  const removeWallet = useCallback(async (id: string) => {
    const { wallets: next, active } = await removeStoredWallet(id);
    setWallets(next);
    if (active) {
      setActiveWalletIdState(active.id);
      setAddress(active.address);
      setSolanaAddress(active.solanaAddress ?? '');
    } else {
      // No wallets left — back to onboarding.
      resetState();
    }
  }, [resetState]);

  const signingBlocked = maintenanceBlocksSigning(maintenance);
  const maintenanceBlocksAppValue = maintenanceBlocksAppFn(maintenance);

  const value = useMemo<AppState>(
    () => ({
      onboarded, unlocked, address, wallets, activeWalletId, activeWalletKind, setActiveWalletKind, switchWallet, removeWallet, refreshWallets,
      solanaAddress, chainAddress, chain,
      availableChains, refreshChains, refreshAdmin,
      adminFees, announcements: visibleAnnouncements, appConfig, adminTokens, adminTokensSynced,
      maintenance, signingBlocked, maintenanceBlocksApp: maintenanceBlocksAppValue,
      adminLastSyncAt, adminSyncVersion, dismissAnnouncement,
      networkMode, transactionActive, setTransactionActive,
      tokens, locks, history, allHistory, notifications, settings,
      discipline,
      loading, hydrated, error, balancesError, historyError, historyNotice, historySettings, rpcNodes, circleArc, circleUsycYield, circleProducts, vaultNote, showDust,
      setOnboarded, setUnlocked, setAddress, setChain,
      addLock, updateLock, addTx, addNotification, markNotificationsRead, updateSettings,
      setShowDust, refreshBalances, refreshLocks, refreshAll, resetState,
    }),
    [onboarded, unlocked, address, wallets, activeWalletId, activeWalletKind, setActiveWalletKind, switchWallet, removeWallet, refreshWallets,
     solanaAddress, chainAddress, chain, availableChains, refreshChains, refreshAdmin,
     adminFees, visibleAnnouncements, appConfig, adminTokens, adminTokensSynced,
     maintenance, signingBlocked, maintenanceBlocksAppValue, adminLastSyncAt, adminSyncVersion, dismissAnnouncement,
     networkMode, transactionActive, setTransactionActive,
     tokens, locks, history, allHistory, notifications, settings,
     discipline, loading, hydrated, error, balancesError, historyError, historyNotice, historySettings, rpcNodes, circleArc, circleUsycYield, circleProducts, vaultNote, showDust,
     setChain, addLock, updateLock, addTx, addNotification, markNotificationsRead, updateSettings,
     refreshBalances, refreshLocks, refreshAll, resetState],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      <UpdateModal update={appUpdate} onDismiss={dismissUpdate} />
    </Ctx.Provider>
  );
}

export function useApp(): AppState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}

/** Non-throwing variant for components that may render outside the
 *  provider (e.g. SignTransactionModal in tests): returns null instead
 *  of throwing, so the caller can fall back to its props. */
export function useAppOptional(): AppState | null {
  return useContext(Ctx);
}

export { ACTIVE_CHAINS };
