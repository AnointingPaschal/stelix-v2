/**
 * Which wallet the Home screen and header show.
 *
 * The app has two wallet kinds on one device: the custodial
 * (seed-phrase) wallets and the Circle wallet (Arc only, no seed
 * phrase, PIN-approved). Only one is "active" at a time — the Home
 * screen, the header pills and the tab screens all follow it.
 *
 * - 'custodial' (default): the active seed-phrase wallet from
 *   lib/wallet.ts, with the chain switcher.
 * - 'circle': the Circle wallet on Arc Mainnet. No chain switch —
 *   the wallet is strictly Arc.
 *
 * Persisted (kv), so the app reopens on the wallet the user was
 * last using. Anything unknown parses back to 'custodial' — a
 * corrupt or future value can never strand the user on a wallet
 * kind the app does not understand.
 */
export type ActiveWalletKind = 'custodial' | 'circle';

export const ACTIVE_WALLET_KIND_KEY = 'stelix.activeWalletKind.v1';

export const DEFAULT_ACTIVE_WALLET_KIND: ActiveWalletKind = 'custodial';

export function parseActiveWalletKind(raw: string | null | undefined): ActiveWalletKind {
  return raw === 'circle' ? 'circle' : 'custodial';
}

/** True when the Circle wallet is the active wallet (Arc only, no
 *  chain switch). Kept as a helper so screens read one predicate
 *  instead of comparing the raw string in a dozen places. */
export function isCircleWalletKind(kind: ActiveWalletKind | null | undefined): boolean {
  return kind === 'circle';
}
