/**
 * ACTIVITY ALERTS — plain-language alerts for everything that moves
 * in the wallet, fired on-device from data the app already has.
 *
 * Sources (no second polling system — this plugs into the flows that
 * already run):
 * - the local tx ledger's receipt poller (lib/localHistory.ts):
 *   a pending tx that confirms / fails fires exactly one alert.
 * - the balance refresh (store/AppContext.tsx): a watched token
 *   balance that grows with no local tx to explain it is an incoming
 *   receive.
 * - the lock refresh (store/AppContext.tsx): a lock that matures, hits
 *   its target, is sold, or has a break requested / executed.
 * - the bridge screen (app/(tabs)/bridge.tsx): burn sent / USDC collected.
 *
 * Plain-language rule (silent app): every title/body here is
 * user-facing, so it never mentions the admin, infrastructure, or how
 * anything works behind the scenes — amounts, tokens and the other
 * party only. No seed phrase, key or push token ever passes through
 * this module.
 *
 * Dedupe: every alert has a stable `key` (tx hash / lock id / balance
 * level). Fired keys are persisted in kv (capped at 500) and also kept
 * in a launch-local set, so an alert fires exactly once even across
 * restarts and repeated poll passes.
 *
 * Limits, stated honestly:
 * - These alerts fire when the app is opened or running. Nothing here
 *   schedules work while the app is closed (iOS throttles background
 *   fetch, so a background scheduler would not be reliable) — alerts
 *   while the app is closed come from remote push, registered in
 *   lib/pushNotifications.ts.
 * - Amounts use BigInt throughout. A received amount is formatted from
 *   raw units with formatRawAmount (truncated, never rounded up, so
 *   the app never claims more arrived than did).
 */
import { kvGet, kvSet } from './storage';
import { shortAddress } from './format';
import type { LocalTxRecord } from './localHistory';
import type { BullLock } from './vault';
import type { TokenBalance } from './balances';

/** Kinds mirror the in-app Notifications feed (store/AppContext.tsx). */
export type ActivityAlertKind = 'info' | 'target' | 'maturity' | 'autosell' | 'security';

/** Where a tap on the alert should open. Pure data — the path mapping
 *  lives in lib/pushNotifications.ts (routePathForNotification). */
export interface AlertRoute {
  screen: 'tx' | 'token' | 'lock' | 'home' | 'notifications';
  hash?: string;
  symbol?: string;
  lockId?: string;
}

export interface ActivityAlert {
  /** Stable dedupe key: tx hash, lock id, or balance level. */
  key: string;
  title: string;
  body: string;
  kind: ActivityAlertKind;
  route: AlertRoute;
  at: number;
}

/* ------------------------------------------------------------------ */
/* Money formatting — BigInt only.                                    */
/* ------------------------------------------------------------------ */

/**
 * Format raw token units as a human amount, truncated (never rounded
 * up) to `maxDp` decimals with trailing zeros stripped. A positive
 * amount too small to show at that precision reads "<0.000001" rather
 * than "0", so the app never reports a real receipt as zero.
 */
export function formatRawAmount(raw: string, decimals: number, maxDp: number = 6): string {
  let value: bigint;
  try {
    value = BigInt(raw);
  } catch {
    return '0';
  }
  if (value <= 0n) return '0';
  if (decimals <= 0) return value.toString();
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const frac = value % base;
  const fracFull = frac.toString().padStart(decimals, '0');
  const shown = fracFull.slice(0, Math.min(maxDp, decimals)).replace(/0+$/, '');
  if (shown === '') {
    // Nothing visible after truncation — but only when the whole part
    // is also zero does the amount need the "<…" form.
    return whole === 0n ? `<0.${'0'.repeat(maxDp - 1)}1` : whole.toString();
  }
  return whole === 0n ? `0.${shown}` : `${whole.toString()}.${shown}`;
}

/* ------------------------------------------------------------------ */
/* Tx alerts — from the receipt poller.                               */
/* ------------------------------------------------------------------ */

function txRoute(record: LocalTxRecord): AlertRoute {
  return { screen: 'tx', hash: record.hash };
}

/**
 * One alert for a local tx that just confirmed / failed. Returns null
 * for types the user is never alerted about (approvals are steps
 * inside a send / swap / lock, not events of their own).
 * A break is told apart by its amount: requesting a break moves no
 * tokens (amount 0), executing one returns the funds.
 */
export function buildTxAlert(
  record: LocalTxRecord,
  newStatus: 'confirmed' | 'failed',
  now: number = Date.now(),
): ActivityAlert | null {
  const amount = record.amount && record.amount !== '0' ? `${record.amount} ${record.tokenSymbol}` : record.tokenSymbol;
  const key = `${record.type}-${newStatus}-${record.hash}`;
  const route = txRoute(record);
  if (newStatus === 'failed') {
    switch (record.type) {
      case 'send':
        return { key, title: 'Send failed', body: `Your send of ${amount} did not go through. Nothing was sent — you can try again.`, kind: 'info', route, at: now };
      case 'swap':
        return { key, title: 'Swap failed', body: `Your swap of ${amount} did not go through. Nothing was swapped — you can try again.`, kind: 'info', route, at: now };
      case 'lock':
        return { key, title: 'Lock failed', body: `Your ${amount} lock did not go through. Nothing was locked — you can try again.`, kind: 'info', route, at: now };
      case 'claim':
        return { key, title: 'Claim failed', body: `Your claim of ${amount} did not go through. Your funds are still locked — you can try again.`, kind: 'info', route, at: now };
      case 'break':
        return { key, title: 'Break failed', body: `Your ${record.tokenSymbol} lock break did not go through. Your lock is unchanged — you can try again.`, kind: 'info', route, at: now };
      case 'bridge':
        return { key, title: 'Bridge failed', body: `Your ${amount} bridge did not go through. Nothing left your wallet — you can try again.`, kind: 'info', route, at: now };
      default:
        return null;
    }
  }
  switch (record.type) {
    case 'send':
      return {
        key,
        title: `Sent ${amount}`,
        body: `You sent ${amount} to ${shortAddress(record.to)}.`,
        kind: 'info',
        route,
        at: now,
      };
    case 'swap':
      return {
        key,
        title: 'Swap complete',
        body: `Your swap of ${amount} is complete.`,
        kind: 'info',
        route,
        at: now,
      };
    case 'lock':
      return {
        key,
        title: 'Lock created',
        body: `${amount} is now locked.`,
        kind: 'info',
        route: { screen: 'token', symbol: record.tokenSymbol },
        at: now,
      };
    case 'claim':
      return {
        key,
        title: 'Claim complete',
        body: `You claimed ${amount} back to your wallet.`,
        kind: 'info',
        route,
        at: now,
      };
    case 'break':
      if (record.amountRaw === '0') {
        return {
          key,
          title: 'Break requested',
          body: `Your ${record.tokenSymbol} lock break is cooling off — you can complete it once the wait ends.`,
          kind: 'info',
          route,
          at: now,
        };
      }
      return {
        key,
        title: 'Break complete',
        body: `Your ${record.tokenSymbol} lock was broken and ${amount} returned to your wallet.`,
        kind: 'info',
        route,
        at: now,
      };
    case 'unlock':
      return {
        key,
        title: 'Unlock complete',
        body: `You unlocked ${amount} back to your wallet.`,
        kind: 'info',
        route,
        at: now,
      };
    case 'bridge':
      return {
        key: `bridge-sent-${record.hash}`,
        title: 'Bridge sent',
        body: `Your ${amount} bridge is on its way. You can collect it on the other side once it is ready.`,
        kind: 'info',
        route: { screen: 'home' },
        at: now,
      };
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ */
/* Bridge alerts — fired by the bridge screen at signing time.        */
/* ------------------------------------------------------------------ */

export function buildBridgeSentAlert(opts: {
  hash: string;
  amount: string;
  symbol: string;
  destName: string;
  now?: number;
}): ActivityAlert {
  return {
    key: `bridge-sent-${opts.hash.toLowerCase()}`,
    title: 'Bridge sent',
    body: `Your ${opts.amount} ${opts.symbol} is on its way to ${opts.destName}. You can collect it there once it is ready.`,
    kind: 'info',
    route: { screen: 'home' },
    at: opts.now ?? Date.now(),
  };
}

export function buildBridgeReceivedAlert(opts: {
  /** The burn hash identifies the bridge (the mint has its own hash). */
  burnHash: string;
  amount: string;
  symbol: string;
  destName: string;
  now?: number;
}): ActivityAlert {
  return {
    key: `bridge-received-${opts.burnHash.toLowerCase()}`,
    title: `You received ${opts.amount} ${opts.symbol}`,
    body: `${opts.amount} ${opts.symbol} arrived in your wallet on ${opts.destName}.`,
    kind: 'info',
    route: { screen: 'token', symbol: opts.symbol },
    at: opts.now ?? Date.now(),
  };
}

/* ------------------------------------------------------------------ */
/* Dedupe — persisted fired keys.                                     */
/* ------------------------------------------------------------------ */

export const NOTIFIED_ALERTS_KEY = 'stelix_notified_alerts_v1';
export const MAX_NOTIFIED_ALERTS = 500;

/** Launch-local mirror of the persisted keys, so a repeat fire inside
 *  one launch is caught without a storage round-trip. */
const notifiedInMemory = new Set<string>();
let notifiedLoaded = false;

async function loadNotifiedKeys(): Promise<Set<string>> {
  if (notifiedLoaded) return notifiedInMemory;
  notifiedLoaded = true;
  try {
    const raw = await kvGet(NOTIFIED_ALERTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const k of parsed) if (typeof k === 'string') notifiedInMemory.add(k);
      }
    }
  } catch {
    // Corrupt store: start empty — worst case is one repeat alert.
  }
  return notifiedInMemory;
}

export async function isAlertNotified(key: string): Promise<boolean> {
  const keys = await loadNotifiedKeys();
  return keys.has(key);
}

export async function markAlertNotified(key: string): Promise<void> {
  const keys = await loadNotifiedKeys();
  keys.add(key);
  try {
    const arr = [...keys].slice(-MAX_NOTIFIED_ALERTS);
    await kvSet(NOTIFIED_ALERTS_KEY, JSON.stringify(arr));
  } catch {
    // Best-effort: the in-memory set still dedupes for this launch.
  }
}

/** Test escape hatch: the kv store is shared in Jest, so tests reset
 *  the launch-local mirror (and the persisted list) between cases. */
export async function resetNotifiedAlertsForTests(): Promise<void> {
  notifiedInMemory.clear();
  notifiedLoaded = false;
  try {
    await kvSet(NOTIFIED_ALERTS_KEY, JSON.stringify([]));
  } catch {
    // ignore
  }
}

/* ------------------------------------------------------------------ */
/* Firing — one alert, once, through the registered sink.             */
/* ------------------------------------------------------------------ */

export interface AlertSink {
  /** False when the user turned alerts off — nothing fires at all. */
  isEnabled: () => boolean;
  /** Show the alert on the phone (local notification). */
  showLocal: (alert: ActivityAlert) => Promise<void>;
  /** Add the alert to the in-app Notifications feed. */
  addToFeed: (alert: ActivityAlert) => void;
}

export type FireResult = 'fired' | 'duplicate' | 'disabled';

let registeredSink: AlertSink | null = null;

/**
 * The app registers its sink once at launch (store/AppContext.tsx):
 * showLocal goes through expo-notifications, addToFeed appends to the
 * Notifications screen. Tests pass an explicit sink instead.
 */
export function registerAlertSink(sink: AlertSink | null): void {
  registeredSink = sink;
}

export function getRegisteredAlertSink(): AlertSink | null {
  return registeredSink;
}

export async function fireActivityAlert(
  alert: ActivityAlert,
  sink: AlertSink | null = registeredSink,
): Promise<FireResult> {
  if (!sink || !sink.isEnabled()) return 'disabled';
  if (await isAlertNotified(alert.key)) return 'duplicate';
  await markAlertNotified(alert.key);
  try {
    await sink.showLocal(alert);
  } catch {
    // A failed local notification must never lose the feed entry.
  }
  try {
    sink.addToFeed(alert);
  } catch {
    // A failed feed write must never crash the flow that fired it.
  }
  return 'fired';
}

/** Poller hook: build the alert for a tx status change and fire it. */
export async function fireTxStatusAlert(
  record: LocalTxRecord,
  newStatus: 'confirmed' | 'failed',
  sink: AlertSink | null = registeredSink,
): Promise<FireResult | 'no-alert'> {
  const alert = buildTxAlert(record, newStatus);
  if (!alert) return 'no-alert';
  return fireActivityAlert(alert, sink);
}

/* ------------------------------------------------------------------ */
/* Incoming receives — balance growth with no local tx to explain it. */
/* ------------------------------------------------------------------ */

export type BalanceSnapshot = Record<string, string>;

export const BALANCE_SNAPSHOT_KEY_PREFIX = 'stelix_balance_snapshot_v1';

/** Snapshot key for one token: its contract address, or `native:<symbol>`
 *  for the chain's native coin (address ''). */
export function tokenSnapshotKey(address: string, symbol: string): string {
  return address ? address.toLowerCase() : `native:${symbol.toLowerCase()}`;
}

export function snapshotFromBalances(tokens: TokenBalance[]): BalanceSnapshot {
  const out: BalanceSnapshot = {};
  for (const t of tokens) out[tokenSnapshotKey(t.address, t.symbol)] = t.balanceRaw;
  return out;
}

export async function loadBalanceSnapshot(wallet: string, chainId: string): Promise<BalanceSnapshot | null> {
  try {
    const raw = await kvGet(`${BALANCE_SNAPSHOT_KEY_PREFIX}:${wallet.toLowerCase()}:${chainId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as BalanceSnapshot;
  } catch {
    return null;
  }
}

export async function saveBalanceSnapshot(
  wallet: string,
  chainId: string,
  snapshot: BalanceSnapshot,
): Promise<void> {
  try {
    await kvSet(`${BALANCE_SNAPSHOT_KEY_PREFIX}:${wallet.toLowerCase()}:${chainId}`, JSON.stringify(snapshot));
  } catch {
    // Best-effort: a missed snapshot just means the next refresh
    // compares against an older one.
  }
}

/**
 * A balance increase is a receive ONLY when no recent local activity
 * can explain it:
 * - a local tx for the same token within 60 minutes (a bridge leg, a
 *   lock / claim / break moving that token), or
 * - ANY local tx for this wallet+chain within 10 minutes (a swap
 *   spends one token and receives another, so the received token has
 *   no record of its own — the swap itself is the explanation).
 * The first snapshot ever taken is a baseline: it never alerts, or
 * every token the user already held would "arrive" on first launch.
 */
export const RECEIVE_SAME_TOKEN_WINDOW_MS = 60 * 60 * 1000;
export const RECEIVE_ANY_TX_WINDOW_MS = 10 * 60 * 1000;

export function detectIncomingReceives(
  prev: BalanceSnapshot | null,
  next: TokenBalance[],
  localTxs: LocalTxRecord[],
  now: number = Date.now(),
): ActivityAlert[] {
  if (!prev) return [];
  const out: ActivityAlert[] = [];
  for (const token of next) {
    const key = tokenSnapshotKey(token.address, token.symbol);
    const prevRaw = prev[key];
    if (prevRaw === undefined) continue; // Newly watched token: baseline, no alert.
    let prevValue: bigint;
    let nextValue: bigint;
    try {
      prevValue = BigInt(prevRaw);
      nextValue = BigInt(token.balanceRaw);
    } catch {
      continue;
    }
    const diff = nextValue - prevValue;
    if (diff <= 0n) continue;
    const tokenAddr = token.address.toLowerCase();
    const explainedBySameToken = localTxs.some(
      (tx) =>
        (tx.tokenAddress ?? '').toLowerCase() === tokenAddr &&
        now - tx.timestamp <= RECEIVE_SAME_TOKEN_WINDOW_MS,
    );
    if (explainedBySameToken) continue;
    const explainedByAnyRecentTx = localTxs.some((tx) => now - tx.timestamp <= RECEIVE_ANY_TX_WINDOW_MS);
    if (explainedByAnyRecentTx) continue;
    const amount = formatRawAmount(diff.toString(), token.decimals);
    out.push({
      key: `received-${key}-${token.balanceRaw}`,
      title: `You received ${amount} ${token.symbol}`,
      body: `${amount} ${token.symbol} arrived in your wallet.`,
      kind: 'info',
      route: { screen: 'token', symbol: token.symbol },
      at: now,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Lock alerts — from the lock refresh.                               */
/* ------------------------------------------------------------------ */

export interface LockAlertOptions {
  /** The maturity-reminders setting gates matured alerts only. */
  maturityReminders: boolean;
}

/**
 * Alerts derived from comparing the fresh lock list with the previous
 * one (null on the first load — transitions cannot be known yet, but
 * a lock that is already matured still alerts, because the unlock
 * date alone is enough).
 *
 * - matured: unlock date reached while the lock is still open.
 * - target hit: the highest price seen is at/above the target price.
 * - target triggered: status flipped to target-triggered (auto-sell
 *   ran), or a lock completed from a live target (not from a claim
 *   after maturity — the claim tx alert covers that).
 * - ladder stage sold: one stage flipped to sold.
 * - break requested: breakRequestedAt appeared.
 * - break executed: status flipped to broken.
 */
export function checkLockAlerts(
  prevLocks: BullLock[] | null,
  locks: BullLock[],
  now: number = Date.now(),
  opts: LockAlertOptions = { maturityReminders: true },
): ActivityAlert[] {
  const out: ActivityAlert[] = [];
  const prevById = new Map((prevLocks ?? []).map((l) => [l.id, l]));
  for (const lock of locks) {
    const prev = prevById.get(lock.id);
    const isOpen = lock.status === 'active' || lock.status === 'partially-sold' || lock.status === 'target-triggered';
    const amount = `${lock.amountRemaining} ${lock.tokenSymbol}`;
    const lockRoute: AlertRoute = { screen: 'lock', lockId: lock.id };

    if (opts.maturityReminders && isOpen && now >= lock.unlockTime) {
      out.push({
        key: `lock-matured-${lock.id}`,
        title: 'Your lock is ready to claim',
        body: `${amount} unlocked — open the lock to claim it back to your wallet.`,
        kind: 'maturity',
        route: lockRoute,
        at: now,
      });
    }

    if (lock.targetPrice !== null && lock.peakPrice >= lock.targetPrice && isOpen) {
      out.push({
        key: `lock-target-${lock.id}`,
        title: `Target reached — ${lock.tokenSymbol}`,
        body: `Your ${lock.tokenSymbol} lock hit its target price.`,
        kind: 'target',
        route: lockRoute,
        at: now,
      });
    }

    if (prev && prev.status !== 'target-triggered' && lock.status === 'target-triggered') {
      out.push({
        key: `lock-triggered-${lock.id}`,
        title: `Your ${lock.tokenSymbol} was sold`,
        body: `Your ${lock.tokenSymbol} lock hit its target and was sold.`,
        kind: 'autosell',
        route: lockRoute,
        at: now,
      });
    }

    if (
      prev &&
      prev.status !== 'completed' &&
      lock.status === 'completed' &&
      prev.status !== 'matured' &&
      lock.targetPrice !== null
    ) {
      out.push({
        key: `lock-triggered-${lock.id}`,
        title: `Your ${lock.tokenSymbol} was sold`,
        body: `Your ${lock.tokenSymbol} lock hit its target and was sold.`,
        kind: 'autosell',
        route: lockRoute,
        at: now,
      });
    }

    if (prev) {
      lock.ladder.forEach((stage, i) => {
        if (stage.status === 'sold' && prev.ladder[i]?.status !== 'sold') {
          out.push({
            key: `lock-stage-sold-${lock.id}-${i}`,
            title: `${lock.tokenSymbol} target stage sold`,
            body: `Part of your ${lock.tokenSymbol} lock was sold at its target.`,
            kind: 'autosell',
            route: lockRoute,
            at: now,
          });
        }
      });
    }

    if (lock.breakRequestedAt !== undefined && prev?.breakRequestedAt === undefined) {
      out.push({
        key: `lock-break-requested-${lock.id}-${lock.breakRequestedAt}`,
        title: 'Break requested',
        body: `Your ${lock.tokenSymbol} lock break is cooling off — you can complete it once the wait ends.`,
        kind: 'info',
        route: lockRoute,
        at: now,
      });
    }

    if (prev && prev.status !== 'broken' && lock.status === 'broken') {
      out.push({
        key: `lock-break-executed-${lock.id}`,
        title: 'Lock broken',
        body: `Your ${lock.tokenSymbol} lock was broken and the funds returned to your wallet.`,
        kind: 'info',
        route: lockRoute,
        at: now,
      });
    }
  }
  return out;
}
