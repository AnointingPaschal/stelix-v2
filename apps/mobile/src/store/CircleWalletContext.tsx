/**
 * Circle wallet state — provider for the Circle (Arc) wallet.
 *
 * What this holds:
 * - status: the probe result from lib/circle.ts ('ready' is the only
 *   state in which Circle can be used; every other state carries an
 *   honest message — Expo Go, web, not-configured, sdk-missing).
 * - user session: Circle userId + userToken + encryptionKey. The
 *   token + key are SESSION secrets: in-memory state ONLY, never
 *   persisted to kv / SecureStore / logs. The backend issues a fresh
 *   userToken per session (POST /api/circle/session, after the
 *   device registers with POST /api/circle/users).
 * - wallets: the user's Circle wallets (SCA for new wallets since
 *   2026-11-29, EOA for legacy wallets — both handled side by side,
 *   SCA preferred; see selectActiveCircleWallet in lib/circle.ts).
 *   Only the wallet id + address are persisted (non-secret, so the
 *   screen can show the last-known address); balances are always
 *   read live from the Arc RPC, never stored.
 *
 * What this NEVER does: talk to api.circle.com, hold the API key,
 * invent a wallet/balance, or auto-sell. Every Circle transaction is
 * a backend-created challenge executed in the Circle PIN UI via the
 * lazily-loaded native SDK — the user approves each one.
 *
 * The provider mounts under AppProvider in src/app/_layout.tsx. It
 * does NOT statically import the Circle SDK (see lib/circle.ts) so
 * Expo Go still launches with Circle disabled.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ethers } from 'ethers';
import { getChain } from '../lib/chains';
import { fetchAdminSync } from '../lib/adminSync';
import { CIRCLE_ARC_GATE_OFF, CIRCLE_USYC_YIELD_GATE_OFF, type CircleArcGate, type CircleUsycYieldGate } from '../lib/circleTokens';
import { CIRCLE_PRODUCTS_ALL_ON, type CircleProducts } from '../lib/circleProducts';
import { recordBroadcastTx } from '../lib/localHistory';
import {
  CIRCLE_ARC_MAINNET,
  CIRCLE_LINKED_METHODS_KEY,
  CIRCLE_NEW_WALLET_ACCOUNT_TYPE,
  DEFAULT_CIRCLE_AUTH_METHODS,
  awaitNewWallet,
  awaitWalletCreation,
  buildContractExecutionChallengeRequest,
  buildCreateWalletChallengeRequest,
  buildSetPinChallengeRequest,
  buildSignTypedDataChallengeRequest,
  buildTransferChallengeRequest,
  createCircleChallenge,
  createCircleSession,
  createCircleUser,
  deriveCircleLoginUserId,
  getCircleConfig,
  getCircleSdkDeviceId,
  getOrCreateCircleDeviceUserId,
  isCircleChallengeInProgressError,
  isCircleLoginMethodError,
  listCircleWallets,
  loadCircleSdk,
  parseLinkedMethods,
  performSocialLogin,
  probeCircleSupport,
  recordLinkedMethod,
  refreshCircleLoginSession,
  requestCircleDeviceToken,
  selectActiveCircleWallet,
  verifyCircleOtp,
  visibleCircleAuthMethods,
  isWebRuntime,
  type CircleAuthMethod,
  type CircleAuthMethods,
  type CircleChallenge,
  type CircleLinkedMethod,
  type CircleLoginSession,
  type CircleSdk,
  type CircleSignInCredentials,
  type CircleSocialProvider,
  type CircleStatus,
  type CircleUserSession,
  type CircleWallet,
} from '../lib/circle';
import {
  assertCanSignGatewayBurnIntent,
  buildBurnIntentTypedData,
  buildGatewayDepositSteps,
  buildGatewayWithdrawalCompleteStep,
  buildGatewayWithdrawalInitiateStep,
  deriveGatewayWithdrawalStatus,
  estimateGatewayTransfer,
  fetchGatewayBalances,
  fetchGatewayWithdrawalState,
  formatUsdcAmount,
  GATEWAY_WITHDRAWAL_RECORD_KEY,
  gatewayWalletAddress,
  getGatewayChain,
  parseGatewayWithdrawalRecord,
  parseUsdcAmount,
  pollGatewayTransferStatus,
  stringifyBurnIntentTypedData,
  submitGatewayTransfer,
  sumAvailableBalance,
  sumTotalBalance,
  GATEWAY_USDC_ARC,
  type GatewayChain,
  type GatewayTransferStatus,
  type GatewayWithdrawalRecord,
} from '../lib/gateway';
import { buildCircleCreateLockChallenge } from '../lib/circleVault';
import { dismissCircleChallengeUi } from '../lib/circleWebSdk';
import type { CreateLockOnChainParams } from '../lib/vault';
import { kvDelete, kvGet, kvSet } from '../lib/storage';

/** Persisted Circle wallet identifiers only (id + address + chain).
 *  No tokens, no keys, no secrets — those live in memory per session. */
const CIRCLE_WALLETS_KEY = 'stelix.circle.wallets.v1';

/** A Circle user session lasts 60 minutes. Refresh after 50, so a
 *  challenge never starts on a token about to expire. */
const CIRCLE_SESSION_MAX_AGE_MS = 50 * 60 * 1000;

/** A social / email login session lasts 14 days. Refresh after 13,
 *  so a challenge never starts on a token about to expire — and the
 *  user is asked to sign in again only when the refresh itself fails
 *  (e.g. the refresh token was revoked). */
const CIRCLE_LOGIN_SESSION_REFRESH_AFTER_MS = 13 * 24 * 60 * 60 * 1000;

/** The 6-digit code Circle emails for an email sign-in. */
const CIRCLE_OTP_CODE_RE = /^\d{6}$/;

export interface CircleState {
  status: CircleStatus;
  /** Honest human-readable status message (see CIRCLE_STATUS_MESSAGES). */
  statusMessage: string;
  /** True only when status === 'ready'. */
  ready: boolean;
  /** True while the first probe is still running. */
  checking: boolean;
  /** Backend's own view of Circle setup (null = backend not reached). */
  backendConfigured: boolean | null;
  /** Sign-in methods the admin switched on to mirror Circle Console
   *  (PIN only until the admin enables more). The sign-in list renders
   *  only these — never a probed or guessed list. */
  authMethods: CircleAuthMethods;
  /** The methods to actually offer: configured minus any hidden after
   *  a 155720 / 155721 failure (in-memory only — a fresh probe shows
   *  them again once Console is fixed). */
  visibleAuthMethods: CircleAuthMethod[];
  /** How this session signed in: 'pin' (default), 'social' (Google /
   *  Apple / Facebook) or 'email' (one-time code). Null before any
   *  session. No PIN setup is needed for social / email sessions. */
  authMethod: 'pin' | 'social' | 'email' | null;
  /** Who signed in (social provider + name/email when Circle returned
   *  them). Shown as plain text; null for PIN sessions. */
  loginIdentity: { provider?: string; email?: string; name?: string } | null;
  /** An email sign-in waiting for its code: the address + the
   *  device-token pair the code is verified against. In-memory only —
   *  the pair is dropped once the code is verified or cancelled. */
  emailLogin: { email: string; deviceToken: string; deviceEncryptionKey: string } | null;
  /** ARC gate for the Circle wallet's default token list (admin-
   *  controlled, default OFF — see lib/circleTokens.ts). The Circle
   *  screen lists ARC only when this is on with a valid address. */
  circleArc: CircleArcGate;
  /** USYC yield gate for the Circle wallet (admin-controlled, default
   *  OFF — see lib/circleTokens.ts). The Circle screen shows the
   *  yield section only when this is on; the section's content is
   *  the honest unavailable state. */
  circleUsycYield: CircleUsycYieldGate;
  /** Circle product switches (Admin → Circle Products, served in
   *  /api/sync — see lib/circleProducts.ts). A switched-off product
   *  is hidden / disabled within one poll (~45s). */
  circleProducts: CircleProducts;
  /** Sign-in credentials the admin saved (Admin → Circle → Sign-in
   *  credentials). Public identifiers + a presence map for the
   *  secrets — never a secret value. The app reads these for display
   *  / diagnostics only: the native SDK takes no client IDs at
   *  runtime (it reads its own bundled config), so no field here
   *  configures a sign-in on the phone. Null when the backend serves
   *  none. */
  signInCredentials: CircleSignInCredentials | null;
  /** Sign-in methods this device has successfully used for Circle
   *  (PIN, Google, Apple, Facebook, email) — identities only, no
   *  secrets. Each method opens its OWN Circle wallet (the SDK has
   *  no way to link methods to one user), so this list is the
   *  redundancy: the user can switch sign-ins when one is later
   *  switched off. */
  linkedMethods: CircleLinkedMethod[];
  userId: string | null;
  /** True once the Circle PIN has been set in this session. */
  pinSet: boolean;
  wallets: CircleWallet[];
  /** True once the persisted wallet list has loaded (first mount
   *  only — a latch, never reset). Home and the header gate on this
   *  while the kind is 'circle': until the list has loaded, the
   *  wallet is unknown, and rendering the custodial wallet would
   *  flash the wrong wallet for a moment. */
  walletsLoaded: boolean;
  /** The Arc Circle wallet in use: an Arc SCA wallet first (what
   *  new wallets are), then an Arc EOA wallet (legacy — keeps
   *  working), then any Arc wallet, then the first wallet. Both
   *  account types live side by side (see selectActiveCircleWallet
   *  in lib/circle.ts). */
  activeWallet: CircleWallet | null;
  busy: boolean;
  error: string | null;
  /** The unified USDC balance (spendable + total, in USDC units) —
   *  null until the first successful read. Only exists after an
   *  explicit deposit; never the wallet's on-chain balance. */
  unifiedBalance: { available: string; total: string } | null;
  unifiedBalanceLoading: boolean;
  refreshStatus: () => Promise<void>;
  /** Create / restore the Circle user session (backend userToken). */
  ensureUser: () => Promise<CircleUserSession>;
  /** Sign in with Google, Apple or Facebook (only offered when the
   *  admin switched the method on). No PIN is involved. */
  loginWithSocial: (provider: CircleSocialProvider) => Promise<void>;
  /** Start an email sign-in: asks the backend for a device token,
   *  which triggers the code email. The code itself is verified by
   *  loginWithEmailVerify. */
  loginWithEmailStart: (email: string) => Promise<void>;
  /** Verify the 6-digit code from the email and sign in. */
  loginWithEmailVerify: (code: string) => Promise<void>;
  /** Drop a pending email sign-in (the code email is ignored). */
  loginWithEmailCancel: () => void;
  /** Set the Circle PIN (first run) via a SET_PIN challenge. */
  setupPin: () => Promise<void>;
  /** Create an SCA Circle wallet on Arc Mainnet via a challenge. */
  createWallet: () => Promise<CircleWallet | null>;
  refreshWallets: () => Promise<void>;
  /** Send USDC on Arc from the Circle wallet (transfer challenge). */
  sendUsdc: (to: string, amount: number) => Promise<string>;
  /** Create a StelixVault lock via Circle (approve + createLock). */
  createVaultLock: (params: CreateLockOnChainParams) => Promise<string>;
  /** Re-read the unified USDC balance (available + total). */
  refreshUnifiedBalance: () => Promise<void>;
  /** Move Arc USDC into the unified balance (approve + deposit). */
  depositToUnifiedBalance: (amountUsdc: number) => Promise<{ approveHash: string; depositHash: string }>;
  /** Spend the unified balance on another chain (estimate -> sign
   *  -> transfer -> poll). The user approves the signature in the
   *  Circle PIN UI; Circle's Forwarding Service mints on arrival. */
  sendUnifiedBalance: (args: {
    destinationChainId: string;
    amountUsdc: number;
  }) => Promise<{ transferId: string; status: GatewayTransferStatus }>;
  /** The Gateway withdrawal in progress on this device (null when
   *  none). Started with initiateGatewayWithdrawal, collected with
   *  completeGatewayWithdrawal once the ~7-day delay has passed. */
  gatewayWithdrawal: GatewayWithdrawalRecord | null;
  /** True while the withdrawal state is being read or written. */
  gatewayWithdrawalLoading: boolean;
  /** Re-read the on-chain withdrawal state and update the tracked
   *  record (waiting -> ready when the delay has passed; clears a
   *  record that no longer exists on-chain). Never throws. */
  refreshGatewayWithdrawal: () => Promise<void>;
  /** Start taking `amountUsdc` out of the unified balance: an
   *  initiateWithdrawal challenge (approved in the Circle PIN UI).
   *  The amount leaves the available balance immediately and becomes
   *  collectable after ~7 days — never instant. Refuses when a
   *  withdrawal is already in progress (a second start would reset
   *  the timer). */
  initiateGatewayWithdrawal: (amountUsdc: number) => Promise<void>;
  /** Collect a withdrawal whose delay has passed: a withdraw
   *  challenge (approved in the Circle PIN UI). The USDC lands in
   *  this Circle wallet on Arc. */
  completeGatewayWithdrawal: () => Promise<string>;
  /** Switch back to the PIN sign-in (the device user's Circle
   *  wallet) after signing in with a social / email method. The
   *  other wallet stays on Circle's side — signing in with PIN
   *  opens it again. */
  signInWithPin: () => Promise<void>;
  clearError: () => void;
}

const Ctx = createContext<CircleState | null>(null);

async function loadPersistedWallets(): Promise<CircleWallet[]> {
  try {
    const raw = await kvGet(CIRCLE_WALLETS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (w): w is CircleWallet =>
        typeof w === 'object' &&
        w !== null &&
        typeof (w as { id?: unknown }).id === 'string' &&
        typeof (w as { address?: unknown }).address === 'string',
    );
  } catch {
    return [];
  }
}

async function persistWallets(wallets: CircleWallet[]): Promise<void> {
  try {
    await kvSet(CIRCLE_WALLETS_KEY, JSON.stringify(wallets));
  } catch {
    // Best-effort: the in-memory list still works this session.
  }
}

/** Load the tracked Gateway withdrawal record from kv (null when
 *  none was started on this device, or the stored value is corrupt). */
async function loadWithdrawalRecord(): Promise<GatewayWithdrawalRecord | null> {
  try {
    const raw = await kvGet(GATEWAY_WITHDRAWAL_RECORD_KEY);
    return parseGatewayWithdrawalRecord(raw ? JSON.parse(raw) : null);
  } catch {
    return null;
  }
}

/** Wrap the callback-style sdk.execute in a promise. Resolves with
 *  the txHash when the challenge completes. */
function executeChallengeWithSdk(
  sdk: CircleSdk,
  session: CircleUserSession,
  challenge: CircleChallenge,
): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      sdk.execute(
        session.userToken,
        session.encryptionKey,
        [challenge.challengeId],
        (result) => {
          const data = result.result.data;
          if (result.result.status === 'COMPLETE') {
            resolve(data?.txHash ?? data?.signedTransaction ?? '');
          } else {
            reject(new Error(`Circle challenge did not complete (status: ${result.result.status}). No transaction was sent.`));
          }
        },
        (err) => {
          reject(new Error(err.message || 'Could not start the transaction. Nothing was sent.'));
        },
      );
    } catch (e) {
      reject(e instanceof Error ? e : new Error('Could not complete the transaction. Nothing was sent.'));
    }
  });
}

/** Add a login session's userToken to a challenge-creation input
 *  (social / email sessions only). The Worker then uses the token as
 *  the X-User-Token instead of minting one from the userId mapping —
 *  those users have no mapping. PIN sessions pass the input through
 *  unchanged. Pure, unit-tested via the login tests. */
function withLoginAuth(
  input: Record<string, unknown>,
  session: CircleUserSession,
): Record<string, unknown> {
  if (session.authMethod && session.authMethod !== 'pin' && session.userToken) {
    return { ...input, userToken: session.userToken };
  }
  return input;
}

/** List wallets for a session: the token path for social / email
 *  sessions (the login userToken in a header — no userId exists for
 *  these users), the userId path for PIN sessions. */
async function listWalletsForSession(session: CircleUserSession): Promise<CircleWallet[]> {
  if (session.authMethod && session.authMethod !== 'pin' && session.userToken) {
    return listCircleWallets(undefined, { userToken: session.userToken });
  }
  return listCircleWallets(session.userId);
}

/**
 * Signing variant of executeChallengeWithSdk: resolves with the
 * EIP-712 `signature` from result.data instead of a txHash. The
 * signature is delivered ONLY to the device in the SDK success
 * result — the server never sees it — so this is the one place the
 * app can capture it (the caller POSTs it to the Gateway API).
 * Existing callers of executeChallengeWithSdk are untouched.
 */
export function executeSigningChallengeWithSdk(
  sdk: CircleSdk,
  session: CircleUserSession,
  challenge: CircleChallenge,
): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      sdk.execute(
        session.userToken,
        session.encryptionKey,
        [challenge.challengeId],
        (result) => {
          const data = result.result.data;
          if (result.result.status === 'COMPLETE') {
            const signature = data?.signature ?? '';
            if (/^0x[0-9a-fA-F]+$/.test(signature)) {
              resolve(signature);
            } else {
              reject(new Error('The signature was not returned. Nothing was sent.'));
            }
          } else {
            reject(new Error(`Circle challenge did not complete (status: ${result.result.status}). Nothing was signed.`));
          }
        },
        (err) => {
          reject(new Error(err.message || 'Could not start signing. Nothing was signed.'));
        },
      );
    } catch (e) {
      reject(e instanceof Error ? e : new Error('Could not complete signing. Nothing was signed.'));
    }
  });
}

export function CircleWalletProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<CircleStatus>('checking');
  const [statusMessage, setStatusMessage] = useState('Checking…');
  const [checking, setChecking] = useState(true);
  const [backendConfigured, setBackendConfigured] = useState<boolean | null>(null);
  const [circleArc, setCircleArc] = useState<CircleArcGate>(CIRCLE_ARC_GATE_OFF);
  const [circleUsycYield, setCircleUsycYield] = useState<CircleUsycYieldGate>(CIRCLE_USYC_YIELD_GATE_OFF);
  const [circleProducts, setCircleProducts] = useState<CircleProducts>(CIRCLE_PRODUCTS_ALL_ON);
  const [signInCredentials, setSignInCredentials] = useState<CircleSignInCredentials | null>(null);
  const [linkedMethods, setLinkedMethods] = useState<CircleLinkedMethod[]>([]);
  const [gatewayWithdrawal, setGatewayWithdrawal] = useState<GatewayWithdrawalRecord | null>(null);
  const [gatewayWithdrawalLoading, setGatewayWithdrawalLoading] = useState(false);
  const [authMethods, setAuthMethods] = useState<CircleAuthMethods>(DEFAULT_CIRCLE_AUTH_METHODS);
  // Methods hidden after a 155720 / 155721 failure (in-memory only —
  // a fresh probe clears them, so a fixed Console shows them again).
  const [hiddenAuthMethods, setHiddenAuthMethods] = useState<CircleAuthMethod[]>([]);
  const [authMethod, setAuthMethod] = useState<'pin' | 'social' | 'email' | null>(null);
  const [loginIdentity, setLoginIdentity] = useState<{ provider?: string; email?: string; name?: string } | null>(null);
  const [emailLogin, setEmailLogin] = useState<{ email: string; deviceToken: string; deviceEncryptionKey: string } | null>(null);
  const visibleAuthMethods = useMemo(() => {
    const methods = visibleCircleAuthMethods(authMethods, hiddenAuthMethods);
    // Web (2026-11-30): PIN only. The Web SDK's social login needs
    // loginConfigs (Google client ID + redirect URI, Firebase for
    // Apple) plus OAuth redirect rehydration the provider does not
    // have yet, and its email OTP takes the code in Circle's iframe
    // UI rather than the app's own code box — so those methods are
    // not offered on web until their web flows are built. The phone
    // is unaffected: it keeps every admin-enabled method.
    return isWebRuntime() ? methods.filter((m) => m === 'pin') : methods;
  }, [authMethods, hiddenAuthMethods]);
  const [userId, setUserId] = useState<string | null>(null);
  const [pinSet, setPinSet] = useState(false);
  const [wallets, setWallets] = useState<CircleWallet[]>([]);
  /** Latch: true once the persisted wallet list has loaded on mount.
   *  The list loads before the network probe (see the mount effect)
   *  so this settles on a local-storage read, not a network round
   *  trip. */
  const [walletsLoaded, setWalletsLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unifiedBalance, setUnifiedBalance] = useState<{ available: string; total: string } | null>(null);
  const [unifiedBalanceLoading, setUnifiedBalanceLoading] = useState(false);
  // Session secrets — memory only, never persisted.
  const sessionRef = useRef<CircleUserSession | null>(null);

  const activeWallet = useMemo(() => selectActiveCircleWallet(wallets), [wallets]);

  /** Record a successful sign-in with `method` on this device
   *  (identities only — no secrets). Best-effort persistence: the
   *  in-memory list still works this session when storage fails. */
  const recordLinked = useCallback(
    async (method: CircleAuthMethod, label: string): Promise<void> => {
      const next = recordLinkedMethod(linkedMethods, method, label);
      setLinkedMethods(next);
      try {
        await kvSet(CIRCLE_LINKED_METHODS_KEY, JSON.stringify(next));
      } catch {
        // Best-effort: the in-memory list still works this session.
      }
    },
    [linkedMethods],
  );

  const refreshStatus = useCallback(async () => {
    setChecking(true);
    try {
      const probe = await probeCircleSupport();
      setStatus(probe.status);
      setStatusMessage(probe.message);
      // The backend's own config is a second opinion: if the backend
      // says Circle is not set up, say so even when the app has an
      // App ID (the endpoints are what actually create wallets).
      const cfg = await getCircleConfig();
      setBackendConfigured(cfg ? cfg.configured : null);
      setSignInCredentials(cfg?.credentials ?? null);
      // Sign-in methods the admin switched on (PIN-only fallback when
      // the backend serves none). A fresh probe clears any method
      // hidden after a login failure — a fixed Console shows it again.
      setAuthMethods(cfg?.authMethods ?? DEFAULT_CIRCLE_AUTH_METHODS);
      setHiddenAuthMethods([]);
      if (cfg && !cfg.configured && probe.status === 'ready') {
        setStatus('not-configured');
        setStatusMessage('This wallet is not set up yet. Please check back later.');
      }
      // ARC gate for the default token list (same /api/sync the
      // custodial wallet polls — never throws, null keeps OFF).
      const sync = await fetchAdminSync();
      if (sync) {
        setCircleArc(sync.circleArc ?? CIRCLE_ARC_GATE_OFF);
        // USYC yield gate: same sync, same fallback — OFF until the
        // admin switches it on.
        setCircleUsycYield(sync.circleUsycYield ?? CIRCLE_USYC_YIELD_GATE_OFF);
        // Circle product switches: same sync, same fallback — all-on
        // (USYC / ARC keep their OFF defaults) until the admin
        // switches a product off.
        setCircleProducts(sync.circleProducts ?? CIRCLE_PRODUCTS_ALL_ON);
      }
    } finally {
      setChecking(false);
    }
  }, []);

  // Restore the last-known wallet addresses first (identifiers
  // only — balances and session are always re-read live), then probe
  // once on mount. The wallets are a local-storage read, so they
  // settle before any network round trip — and the walletsLoaded
  // latch lets Home and the header hold a blank instead of flashing
  // the custodial wallet while the kind is 'circle' and the list is
  // still unknown. (Before this, the probe ran first and the wallets
  // loaded only after it, so a 'circle' Home rendered custodial for
  // seconds on a slow connection.) loadPersistedWallets never throws
  // (it catches internally and returns []), so the latch always
  // settles.
  useEffect(() => {
    void (async () => {
      const persisted = await loadPersistedWallets();
      setWallets(persisted);
      setWalletsLoaded(true);
      await refreshStatus();
      try {
        const rawLinked = await kvGet(CIRCLE_LINKED_METHODS_KEY);
        setLinkedMethods(parseLinkedMethods(rawLinked ? JSON.parse(rawLinked) : null));
      } catch {
        setLinkedMethods([]);
      }
      try {
        const rawWithdrawal = await kvGet(GATEWAY_WITHDRAWAL_RECORD_KEY);
        setGatewayWithdrawal(parseGatewayWithdrawalRecord(rawWithdrawal ? JSON.parse(rawWithdrawal) : null));
      } catch {
        setGatewayWithdrawal(null);
      }
      try {
        setUserId(await getOrCreateCircleDeviceUserId());
      } catch {
        // No stored user id — a fresh session starts anonymous.
      }
    })();
  }, [refreshStatus]);

  const requireReady = useCallback((): void => {
    if (status !== 'ready') {
      throw new Error(statusMessage);
    }
  }, [status, statusMessage]);

  const ensureUser = useCallback(async (): Promise<CircleUserSession> => {
    requireReady();
    const current = sessionRef.current;
    // Social / email login session (14-day userToken): fresh for 13
    // days, then refresh with the login result's refreshToken. A
    // failed refresh (revoked / expired) clears the session and asks
    // the user to sign in again — the PIN re-mint below must never
    // run for a login session, it would mint a session for a different
    // (device) user. A login session with no refreshToken cannot
    // refresh either: same sign-in-again path.
    if (current && current.authMethod && current.authMethod !== 'pin') {
      if (Date.now() - (current.issuedAt ?? 0) < CIRCLE_LOGIN_SESSION_REFRESH_AFTER_MS) {
        return current;
      }
      if (!current.refreshToken) {
        sessionRef.current = null;
        setAuthMethod(null);
        setLoginIdentity(null);
        throw new Error('Your sign-in expired. Sign in again.');
      }
      try {
        const sdk = await loadCircleSdk();
        const deviceId = sdk ? getCircleSdkDeviceId(sdk) : '';
        const refreshed = await refreshCircleLoginSession({
          userToken: current.userToken,
          refreshToken: current.refreshToken,
          ...(deviceId ? { deviceId } : {}),
        });
        const next: CircleUserSession = {
          ...current,
          userToken: refreshed.userToken,
          encryptionKey: refreshed.encryptionKey,
          refreshToken: refreshed.refreshToken ?? current.refreshToken,
          issuedAt: Date.now(),
        };
        sessionRef.current = next;
        return next;
      } catch (e) {
        sessionRef.current = null;
        setAuthMethod(null);
        setLoginIdentity(null);
        throw e instanceof Error ? e : new Error('Your sign-in expired. Sign in again.');
      }
    }
    const fresh = current;
    if (fresh && Date.now() - (fresh.issuedAt ?? 0) < CIRCLE_SESSION_MAX_AGE_MS) {
      return fresh;
    }
    // The session path, end to end (fixed 2026-11-29 — see
    // CIRCLE.md): the device id is a UUID this device generated;
    // POST /api/circle/users registers it with Circle (idempotent);
    // POST /api/circle/session then mints a fresh 60-minute
    // userToken + encryptionKey for that mapped user. The old client
    // posted {} with no userId and expected a session back from the
    // users endpoint — the Worker never returned one, so no mobile
    // Circle call could ever have completed.
    const deviceUserId = await getOrCreateCircleDeviceUserId();
    setUserId(deviceUserId);
    await createCircleUser(deviceUserId);
    const session = await createCircleSession(deviceUserId);
    sessionRef.current = session;
    setAuthMethod('pin');
    return session;
  }, [requireReady]);

  const executeChallenge = useCallback(
    async (challenge: CircleChallenge): Promise<string> => {
      const session = await ensureUser();
      const sdk = await loadCircleSdk();
      if (!sdk) {
        throw new Error('Circle could not start. Try again.');
      }
      return executeChallengeWithSdk(sdk, session, challenge);
    },
    [ensureUser],
  );

  /** Execute a SIGN_TYPED_DATA challenge and resolve the EIP-712
   *  signature (not a txHash). The signature exists only in the SDK
   *  result on this device — it is never sent to the backend. */
  const executeSigningChallenge = useCallback(
    async (challenge: CircleChallenge): Promise<string> => {
      const session = await ensureUser();
      const sdk = await loadCircleSdk();
      if (!sdk) {
        throw new Error('Circle could not start. Try again.');
      }
      return executeSigningChallengeWithSdk(sdk, session, challenge);
    },
    [ensureUser],
  );

  const setupPin = useCallback(async (): Promise<void> => {
    requireReady();
    setBusy(true);
    setError(null);
    try {
      const session = await ensureUser();
      // Snapshot first: the initialize challenge creates the first
      // wallet, and the poll below must only count one that did not
      // exist before it. Best-effort — a failed snapshot must not
      // fail PIN setup; the poll then counts any wallet as new.
      const before = await listWalletsForSession(session).catch(() => [] as CircleWallet[]);
      const beforeIds = new Set(before.map((w) => w.id));
      // PIN setup also creates the first wallet at Circle, so the
      // initialize challenge carries the new-wallet account type
      // (SCA) — otherwise the first wallet would be EOA and the later
      // createWallet call would make a second, SCA one.
      const challenge = await createCircleChallenge(
        buildSetPinChallengeRequest(session.userId, CIRCLE_NEW_WALLET_ACCOUNT_TYPE),
      );
      try {
        await executeChallenge(challenge);
      } catch (e) {
        // The Web SDK can report the initialize challenge as
        // IN_PROGRESS when the PIN UI closes before Circle's backend
        // flips it to COMPLETE — the PIN is still set (2026-11-30
        // browser proof: the later Create flow accepted the PIN).
        // That is "no verdict yet", not a failure: verify by
        // waiting for the wallet below. Any other error still
        // fails here.
        if (!isCircleChallengeInProgressError(e)) throw e;
      }
      // The initialize challenge created the first wallet, but it
      // appears ~45s later — a single re-list runs too early and the
      // screen keeps saying "No Circle wallet on this device yet",
      // funnelling the user into Create Arc Wallet for a duplicate
      // (2026-11-30 browser proof). Poll briefly for it instead.
      // Best-effort: the PIN UI itself completed, so a wallet that
      // never appears within the cap must not fail PIN setup — it
      // shows up on the next refresh.
      const created = await awaitNewWallet({
        listWallets: () => listWalletsForSession(session),
        beforeIds,
      });
      try {
        const list = await listWalletsForSession(session);
        setWallets(list);
        await persistWallets(list);
      } catch {
        // Keep the last-known list; the next refresh picks it up.
      }
      setPinSet(true);
      await recordLinked('pin', 'PIN');
      // Circle's full-screen iframe can stay covering the app when
      // its service posts neither onComplete nor onClose — dismiss
      // it now the wallet is confirmed, or the page looks frozen
      // even though the wallet is already created.
      if (created) dismissCircleChallengeUi();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'PIN setup did not work. Try again.';
      setError(msg);
      throw new Error(msg);
    } finally {
      setBusy(false);
    }
  }, [ensureUser, executeChallenge, recordLinked, requireReady]);

  const refreshWallets = useCallback(async (): Promise<void> => {
    if (status !== 'ready') return;
    try {
      const session = sessionRef.current ?? (await ensureUser());
      // Login sessions list by token (no userId exists for them);
      // PIN sessions list by the mapped device user id.
      const list = await listWalletsForSession(session);
      setWallets(list);
      await persistWallets(list);
    } catch (e) {
      // A failed refresh keeps the last-known list — never blank it
      // on a network error.
      setError(e instanceof Error ? e.message : 'Could not refresh Circle wallets.');
    }
  }, [ensureUser, status]);

  /** Hide a sign-in method after it fails with Circle 155720 /
   *  155721 (not set up in Console, or its native setup missing).
   *  In-memory only — a fresh probe shows it again. */
  const hideAuthMethod = useCallback((method: CircleAuthMethod) => {
    setHiddenAuthMethods((prev) => (prev.includes(method) ? prev : [...prev, method]));
  }, []);

  /** Store a social / email login result as the in-memory session
   *  (secrets never persisted) and load its wallets. The session's
   *  userId is the derived login key (social:<provider>:<uuid> /
   *  email:<address>), or the device id when the result carries no
   *  identity — it is only a label; challenges + wallets resolve by
   *  the login userToken, never by this key. */
  const applyLoginResult = useCallback(
    async (result: CircleLoginSession, method: 'social' | 'email', fallbackEmail?: string): Promise<void> => {
      const derived = deriveCircleLoginUserId({
        provider: result.provider,
        socialUserUUID: result.socialUserUUID,
        email: result.email ?? fallbackEmail,
      });
      const userId = derived ?? (await getOrCreateCircleDeviceUserId());
      const session: CircleUserSession = {
        userId,
        userToken: result.userToken,
        encryptionKey: result.encryptionKey,
        refreshToken: result.refreshToken,
        authMethod: method,
        issuedAt: Date.now(),
      };
      sessionRef.current = session;
      setUserId(userId);
      setAuthMethod(method);
      setPinSet(false);
      setLoginIdentity({
        ...(result.provider ? { provider: result.provider } : {}),
        ...(result.email ?? fallbackEmail ? { email: result.email ?? fallbackEmail } : {}),
        ...(result.name ? { name: result.name } : {}),
      });
      // Record the method on this device: a social / email sign-in
      // opens its OWN Circle wallet (the SDK cannot link methods to
      // one user), so this list is what lets the user switch back
      // when one method is later switched off.
      const linkedMethod: CircleAuthMethod =
        method === 'email'
          ? 'emailOtp'
          : result.provider === 'Google'
            ? 'google'
            : result.provider === 'Apple'
              ? 'apple'
              : result.provider === 'Facebook'
                ? 'facebook'
                : 'emailOtp';
      await recordLinked(
        linkedMethod,
        method === 'email'
          ? (result.email ?? fallbackEmail ?? 'Email')
          : (result.provider ?? 'Social'),
      );
      const list = await listWalletsForSession(session);
      setWallets(list);
      await persistWallets(list);
    },
    [recordLinked],
  );

  const loginWithSocial = useCallback(
    async (provider: CircleSocialProvider): Promise<void> => {
      requireReady();
      const method: CircleAuthMethod =
        provider === 'Google' ? 'google' : provider === 'Apple' ? 'apple' : 'facebook';
      setBusy(true);
      setError(null);
      try {
        const sdk = await loadCircleSdk();
        if (!sdk) throw new Error('Circle could not start. Try again.');
        const deviceId = getCircleSdkDeviceId(sdk);
        if (!deviceId) throw new Error('Circle could not start. Try again.');
        // The device-token pair comes from the Worker (API-key-gated);
        // the provider sheet opens on the phone in performLogin.
        const pair = await requestCircleDeviceToken({ kind: 'social', deviceId });
        const result = await performSocialLogin(sdk, provider, pair.deviceToken, pair.deviceEncryptionKey);
        await applyLoginResult(result, 'social');
      } catch (e) {
        // 155720 / 155721 means this method is not set up (Console
        // or native setup missing): hide the button instead of
        // offering a sign-in that cannot work.
        if (isCircleLoginMethodError(e)) hideAuthMethod(method);
        const msg = e instanceof Error ? e.message : 'Sign-in did not work. Try again.';
        setError(msg);
        throw new Error(msg);
      } finally {
        setBusy(false);
      }
    },
    [applyLoginResult, hideAuthMethod, requireReady],
  );

  const loginWithEmailStart = useCallback(
    async (email: string): Promise<void> => {
      requireReady();
      const clean = email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
        throw new Error('Enter a valid email address.');
      }
      setBusy(true);
      setError(null);
      try {
        const sdk = await loadCircleSdk();
        if (!sdk) throw new Error('Circle could not start. Try again.');
        const deviceId = getCircleSdkDeviceId(sdk);
        if (!deviceId) throw new Error('Circle could not start. Try again.');
        // The Worker call also triggers Circle sending the code to
        // this address (via the SMTP provider set in Console).
        const pair = await requestCircleDeviceToken({ kind: 'email', deviceId, email: clean });
        setEmailLogin({ email: clean, deviceToken: pair.deviceToken, deviceEncryptionKey: pair.deviceEncryptionKey });
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Could not send the code. Try again.';
        setError(msg);
        throw new Error(msg);
      } finally {
        setBusy(false);
      }
    },
    [requireReady],
  );

  const loginWithEmailVerify = useCallback(
    async (code: string): Promise<void> => {
      requireReady();
      const pending = emailLogin;
      if (!pending) throw new Error('Enter your email first — the code goes to that address.');
      const clean = code.trim();
      if (!CIRCLE_OTP_CODE_RE.test(clean)) {
        throw new Error('Enter the 6-digit code from the email.');
      }
      setBusy(true);
      setError(null);
      try {
        const sdk = await loadCircleSdk();
        if (!sdk) throw new Error('Circle could not start. Try again.');
        // Explicit-code path: the app passes the typed code — the SDK
        // does not prompt for it (see lib/circle.ts).
        const result = await verifyCircleOtp(sdk, clean, pending.deviceToken, pending.deviceEncryptionKey);
        setEmailLogin(null);
        await applyLoginResult(result, 'email', pending.email);
      } catch (e) {
        if (isCircleLoginMethodError(e)) hideAuthMethod('emailOtp');
        const msg = e instanceof Error ? e.message : 'That code did not work. Try again.';
        setError(msg);
        throw new Error(msg);
      } finally {
        setBusy(false);
      }
    },
    [applyLoginResult, emailLogin, hideAuthMethod, requireReady],
  );

  const loginWithEmailCancel = useCallback(() => {
    setEmailLogin(null);
  }, []);

  /** Switch back to the PIN sign-in (the device user's Circle wallet)
   *  after signing in with a social / email method. The other
   *  wallet stays on Circle's side — signing in with PIN opens it
   *  again. Drops the login session first: ensureUser returns a fresh
   *  login session while one exists, so the PIN path would never run. */
  const signInWithPin = useCallback(async (): Promise<void> => {
    requireReady();
    setBusy(true);
    setError(null);
    try {
      sessionRef.current = null;
      setAuthMethod(null);
      setLoginIdentity(null);
      const session = await ensureUser();
      const list = await listWalletsForSession(session);
      setWallets(list);
      await persistWallets(list);
      await recordLinked('pin', 'PIN');
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Could not sign in with PIN. Try again.';
      setError(msg);
      throw new Error(msg);
    } finally {
      setBusy(false);
    }
  }, [ensureUser, recordLinked, requireReady]);

  const createWallet = useCallback(async (): Promise<CircleWallet | null> => {
    requireReady();
    setBusy(true);
    setError(null);
    try {
      const session = await ensureUser();
      // Snapshot + challenge creation are independent network calls
      // — run them together instead of sequentially, so a slow
      // connection does not pay two round trips before Circle's PIN
      // prompt can even open. The snapshot still only counts wallets
      // that existed before this challenge: the list call is bounded
      // to 15s, far inside the ~45s before Circle creates the wallet.
      const [before, challenge] = await Promise.all([
        listWalletsForSession(session),
        createCircleChallenge(
          withLoginAuth(buildCreateWalletChallengeRequest(session.userId, CIRCLE_ARC_MAINNET), session),
        ),
      ]);
      const beforeIds = new Set(before.map((w) => w.id));
      // Do NOT await the execute callback alone: on web the Web
      // SDK's execute() callback never fires for a createWallet
      // challenge when Circle's service closes the prompt without a
      // result — the wallet is still created at Circle (~45s in the
      // 2026-11-30 proof) while the app spins forever. Poll the
      // wallet list instead: a newly-appeared wallet resolves
      // immediately, and the 5-minute cap throws a plain message
      // instead of hanging. See awaitWalletCreation in lib/circle.ts.
      const polled = await awaitWalletCreation({
        execute: executeChallenge(challenge),
        listWallets: () => listWalletsForSession(session),
        beforeIds,
      });
      const list = await listWalletsForSession(session);
      setWallets(list);
      await persistWallets(list);
      // Circle's full-screen iframe can stay covering the app when
      // its service posts neither onComplete nor onClose — dismiss
      // it now the wallet is confirmed, or the page looks frozen
      // even though the wallet is already created.
      if (polled) dismissCircleChallengeUi();
      // Prefer the SCA wallet just created; an EOA wallet from an
      // older client still counts (see selectActiveCircleWallet).
      const created = selectActiveCircleWallet(list);
      if (!created) {
        throw new Error('The wallet was not created. Please try again later.');
      }
      return created;
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Could not create the wallet. Try again.';
      setError(msg);
      throw new Error(msg);
    } finally {
      setBusy(false);
    }
  }, [ensureUser, executeChallenge, requireReady]);

  const sendUsdc = useCallback(
    async (to: string, amount: number): Promise<string> => {
      requireReady();
      if (!activeWallet) throw new Error('No Circle wallet yet — create one first.');
      setBusy(true);
      setError(null);
      try {
        const session = await ensureUser();
        const challenge = await createCircleChallenge(
          withLoginAuth(
            buildTransferChallengeRequest({
              userId: session.userId,
              walletId: activeWallet.id,
              to,
              amount,
              tokenSymbol: 'USDC',
              blockchain: CIRCLE_ARC_MAINNET,
            }),
            session,
          ),
        );
        const txHash = await executeChallenge(challenge);
        if (!txHash) throw new Error('The transfer finished but could not be confirmed. Check History.');
        // The USDC transfer was broadcast on Arc — record it.
        // Never throws into the send flow.
        await recordBroadcastTx({
          hash: txHash,
          chain: 'arc-mainnet',
          wallet: activeWallet.address,
          type: 'send',
          tokenSymbol: 'USDC',
          tokenAddress: getChain('arc-mainnet').stablecoins?.USDC ?? null,
          amount: amount.toString(),
          amountRaw: ethers.parseUnits(amount.toString(), 6).toString(),
          from: activeWallet.address,
          to,
          timestamp: Date.now(),
        });
        return txHash;
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Could not send. Nothing was sent.';
        setError(msg);
        throw new Error(msg);
      } finally {
        setBusy(false);
      }
    },
    [activeWallet, ensureUser, executeChallenge, requireReady],
  );

  const createVaultLock = useCallback(
    async (params: CreateLockOnChainParams): Promise<string> => {
      requireReady();
      if (!activeWallet) throw new Error('No Circle wallet yet — create one first.');
      // Refuses honestly when no vault is deployed (today: always) or
      // the chain is not Arc — before any challenge is created.
      const built = buildCircleCreateLockChallenge(params);
      if (!built.ok) throw new Error(built.reason);
      setBusy(true);
      setError(null);
      try {
        const session = await ensureUser();
        let lastTxHash = '';
        for (const step of built.steps) {
          const challenge = await createCircleChallenge(
            withLoginAuth(
              buildContractExecutionChallengeRequest({
                userId: session.userId,
                walletId: activeWallet.id,
                contractAddress: step.contractAddress,
                abiFunctionSignature: step.abiFunctionSignature,
                abiParameters: step.abiParameters,
                callData: step.callData,
                blockchain: CIRCLE_ARC_MAINNET,
              }),
              session,
            ),
          );
          const stepHash = await executeChallenge(challenge);
          // Each Circle step is its own broadcast tx: record the
          // approve and the createLock separately, as each completes.
          // A step that returns no hash is not recorded (and the
          // final check below still fails the lock, as before).
          if (stepHash) {
            const amountRaw =
              step.kind === 'approve' ? String(step.abiParameters[1]) : ethers.parseUnits(params.amount.toString(), params.tokenDecimals).toString();
            await recordBroadcastTx({
              hash: stepHash,
              chain: params.chainId,
              wallet: activeWallet.address,
              type: step.kind === 'approve' ? 'approve' : 'lock',
              tokenSymbol: params.tokenSymbol ?? '',
              tokenAddress: params.tokenAddress,
              amount: params.amount.toString(),
              amountRaw,
              from: activeWallet.address,
              to: built.vaultAddress,
              timestamp: Date.now(),
            });
          }
          lastTxHash = stepHash;
        }
        if (!lastTxHash) throw new Error('The lock finished but could not be confirmed. Check the Vault.');
        return lastTxHash;
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Could not create the lock. Nothing was locked.';
        setError(msg);
        throw new Error(msg);
      } finally {
        setBusy(false);
      }
    },
    [activeWallet, ensureUser, executeChallenge, requireReady],
  );

  const refreshUnifiedBalance = useCallback(async (): Promise<void> => {
    if (!activeWallet) return;
    setUnifiedBalanceLoading(true);
    try {
      // The Circle wallet is Arc mainnet, so the Gateway balance is
      // read on mainnet. Only the unified balance — never the
      // wallet's on-chain Arc balance — is summed here.
      const rows = await fetchGatewayBalances('mainnet', { depositor: activeWallet.address });
      setUnifiedBalance({
        available: formatUsdcAmount(sumAvailableBalance(rows)),
        total: formatUsdcAmount(sumTotalBalance(rows)),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your balance. Try again.');
    } finally {
      setUnifiedBalanceLoading(false);
    }
  }, [activeWallet]);

  const depositToUnifiedBalance = useCallback(
    async (amountUsdc: number): Promise<{ approveHash: string; depositHash: string }> => {
      requireReady();
      if (!activeWallet) throw new Error('No Circle wallet yet — create one first.');
      if (!(amountUsdc > 0)) throw new Error('Enter an amount greater than 0.');
      // A plain transfer to the GatewayWallet is NOT credited (funds
      // lost) — deposits always go through approve + deposit, each
      // approved in the Circle PIN UI. The deposit is an on-chain
      // transaction, which is also what lets the wallet sign typed
      // data afterwards (SCA wallets cannot sign before their first
      // on-chain transaction).
      let amountBaseUnits: string;
      try {
        amountBaseUnits = parseUsdcAmount(String(amountUsdc));
      } catch {
        throw new Error('Enter an amount in USDC, up to 6 decimal places.');
      }
      setBusy(true);
      setError(null);
      try {
        const session = await ensureUser();
        const steps = buildGatewayDepositSteps({ network: 'mainnet', amountBaseUnits });
        let approveHash = '';
        let depositHash = '';
        for (const step of steps) {
          const challenge = await createCircleChallenge(
            withLoginAuth(
              buildContractExecutionChallengeRequest({
                userId: session.userId,
                walletId: activeWallet.id,
                contractAddress: step.contractAddress,
                abiFunctionSignature: step.abiFunctionSignature,
                abiParameters: step.abiParameters,
                callData: step.callData,
                blockchain: CIRCLE_ARC_MAINNET,
              }),
              session,
            ),
          );
          const stepHash = await executeChallenge(challenge);
          if (!stepHash) throw new Error('The deposit finished but could not be confirmed. Check History.');
          if (step.kind === 'approve') {
            approveHash = stepHash;
            await recordBroadcastTx({
              hash: stepHash,
              chain: 'arc-mainnet',
              wallet: activeWallet.address,
              type: 'approve',
              tokenSymbol: 'USDC',
              tokenAddress: GATEWAY_USDC_ARC,
              amount: amountUsdc.toString(),
              amountRaw: amountBaseUnits,
              from: activeWallet.address,
              to: gatewayWalletAddress('mainnet'),
              timestamp: Date.now(),
            });
          } else {
            depositHash = stepHash;
            await recordBroadcastTx({
              hash: stepHash,
              chain: 'arc-mainnet',
              wallet: activeWallet.address,
              type: 'send',
              tokenSymbol: 'USDC',
              tokenAddress: GATEWAY_USDC_ARC,
              amount: amountUsdc.toString(),
              amountRaw: amountBaseUnits,
              from: activeWallet.address,
              to: gatewayWalletAddress('mainnet'),
              timestamp: Date.now(),
            });
          }
        }
        await refreshUnifiedBalance();
        return { approveHash, depositHash };
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Could not add to your balance. Nothing was moved.';
        setError(msg);
        throw new Error(msg);
      } finally {
        setBusy(false);
      }
    },
    [activeWallet, ensureUser, executeChallenge, refreshUnifiedBalance, requireReady],
  );

  const sendUnifiedBalance = useCallback(
    async (args: {
      destinationChainId: string;
      amountUsdc: number;
    }): Promise<{ transferId: string; status: GatewayTransferStatus }> => {
      requireReady();
      if (!activeWallet) throw new Error('No Circle wallet yet — create one first.');
      const destination: GatewayChain | null = getGatewayChain(args.destinationChainId);
      if (!destination) throw new Error('Pick a destination to send to.');
      if (!(args.amountUsdc > 0)) throw new Error('Enter an amount greater than 0.');
      let amountBaseUnits: string;
      try {
        amountBaseUnits = parseUsdcAmount(String(args.amountUsdc));
      } catch {
        throw new Error('Enter an amount in USDC, up to 6 decimal places.');
      }
      setBusy(true);
      setError(null);
      try {
        // Spend only what is available — never the total, which can
        // include funds still settling. This check is ALSO the
        // deposit-before-signing gate for SCA wallets: an available
        // balance can only come from a deposit (two on-chain
        // transactions from this wallet), so an SCA wallet with no
        // available balance is refused here with an honest message
        // instead of failing cryptically at the signing challenge
        // (SCA wallets cannot sign typed data before their first
        // on-chain transaction — see assertCanSignGatewayBurnIntent).
        const rows = await fetchGatewayBalances('mainnet', { depositor: activeWallet.address });
        const available = sumAvailableBalance(rows);
        assertCanSignGatewayBurnIntent({
          accountType: activeWallet.accountType,
          availableBalanceBaseUnits: available,
          amountBaseUnits,
        });
        const session = await ensureUser();
        const source = getGatewayChain('arc');
        if (!source) throw new Error('Could not start the transfer. Try again.');
        // Estimate first with placeholder limits: the estimate is the
        // authoritative fee, and it returns the maxFee +
        // maxBlockHeight the real intent must carry. Never sign with
        // a guessed limit (and never maxUint256 in production).
        const draft = buildBurnIntentTypedData({
          network: 'mainnet',
          source,
          destination,
          walletAddress: activeWallet.address,
          valueBaseUnits: amountBaseUnits,
          maxFeeBaseUnits: '0',
          maxBlockHeight: '1',
        });
        const estimate = await estimateGatewayTransfer('mainnet', draft.message);
        const typedData = buildBurnIntentTypedData({
          network: 'mainnet',
          source,
          destination,
          walletAddress: activeWallet.address,
          valueBaseUnits: amountBaseUnits,
          maxFeeBaseUnits: estimate.maxFeeBaseUnits,
          maxBlockHeight: estimate.maxBlockHeight,
        });
        const challenge = await createCircleChallenge(
          withLoginAuth(
            buildSignTypedDataChallengeRequest({
              userId: session.userId,
              walletId: activeWallet.id,
              typedData: stringifyBurnIntentTypedData(typedData),
            }),
            session,
          ),
        );
        // The signature lives only in the SDK result on this device.
        const signature = await executeSigningChallenge(challenge);
        // The Forwarding Service mints on the destination chain:
        // the Arc-only Circle wallet cannot submit the mint itself.
        const result = await submitGatewayTransfer(
          'mainnet',
          [{ burnIntent: typedData.message, signature }],
          { enableForwarder: true },
        );
        // Attestations expire after 10 minutes; the poll watches for
        // finalized / failed / expired (~2 minutes, then the screen
        // reports the last seen state honestly).
        const polled = await pollGatewayTransferStatus('mainnet', result.transferId);
        await refreshUnifiedBalance();
        return { transferId: result.transferId, status: polled.status };
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Could not send. Nothing was sent.';
        setError(msg);
        throw new Error(msg);
      } finally {
        setBusy(false);
      }
    },
    [activeWallet, ensureUser, executeSigningChallenge, refreshUnifiedBalance, requireReady],
  );

  const clearError = useCallback(() => setError(null), []);

  // --- Gateway withdrawal (Task 2a) -------------------------------------
  // The 7-day trustless path out of the unified balance. The record
  // is tracked on this device only (a withdrawal started on another
  // device is not tracked here); the on-chain state is the truth and
  // refreshGatewayWithdrawal re-reads it.

  /** Persist the tracked withdrawal record (best-effort). */
  const persistGatewayWithdrawal = useCallback(async (record: GatewayWithdrawalRecord | null): Promise<void> => {
    setGatewayWithdrawal(record);
    try {
      if (record) await kvSet(GATEWAY_WITHDRAWAL_RECORD_KEY, JSON.stringify(record));
      else await kvDelete(GATEWAY_WITHDRAWAL_RECORD_KEY);
    } catch {
      // Best-effort: the in-memory record still works this session.
    }
  }, []);

  /** Re-read the on-chain withdrawal state and update the tracked
   *  record (waiting -> ready when the delay has passed; clears a
   *  record that no longer exists on-chain — it was collected
   *  elsewhere). Never throws. */
  const refreshGatewayWithdrawal = useCallback(async (): Promise<void> => {
    if (!activeWallet) return;
    setGatewayWithdrawalLoading(true);
    try {
      const record = await loadWithdrawalRecord();
      const state = await fetchGatewayWithdrawalState('mainnet', activeWallet.address, {
        rpcUrl: getChain('arc-mainnet').rpcUrl,
      });
      const derived = deriveGatewayWithdrawalStatus(state);
      if (derived === 'none') {
        if (record) await persistGatewayWithdrawal(null);
        return;
      }
      // A withdrawal started on another device is not tracked here.
      if (!record) return;
      await persistGatewayWithdrawal({
        ...record,
        status: derived === 'ready' ? 'ready' : 'initiated',
        withdrawalBlock: state.withdrawalBlock,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check the withdrawal. Try again.');
    } finally {
      setGatewayWithdrawalLoading(false);
    }
  }, [activeWallet, persistGatewayWithdrawal]);

  /** Start taking `amountUsdc` out of the unified balance: an
   *  initiateWithdrawal challenge (approved in the Circle PIN UI).
   *  The amount leaves the available balance immediately and becomes
   *  collectable after ~7 days — never instant. Refuses when a
   *  withdrawal is already in progress (a second start would reset
   *  the timer) and when the amount exceeds the available balance. */
  const initiateGatewayWithdrawal = useCallback(
    async (amountUsdc: number): Promise<void> => {
      requireReady();
      if (!activeWallet) throw new Error('No Circle wallet yet — create one first.');
      if (!(amountUsdc > 0)) throw new Error('Enter an amount greater than 0.');
      const existing = await loadWithdrawalRecord();
      if (existing) {
        throw new Error('A withdrawal is already in progress — starting another would restart the 7-day wait.');
      }
      let amountBaseUnits: string;
      try {
        amountBaseUnits = parseUsdcAmount(String(amountUsdc));
      } catch {
        throw new Error('Enter an amount in USDC, up to 6 decimal places.');
      }
      setBusy(true);
      setError(null);
      try {
        const rows = await fetchGatewayBalances('mainnet', { depositor: activeWallet.address });
        const available = sumAvailableBalance(rows);
        if (BigInt(amountBaseUnits) > BigInt(available)) {
          throw new Error(
            `You have ${formatUsdcAmount(available)} USDC available to use — add more to your balance first.`,
          );
        }
        const session = await ensureUser();
        const step = buildGatewayWithdrawalInitiateStep({ network: 'mainnet', amountBaseUnits });
        const challenge = await createCircleChallenge(
          withLoginAuth(
            buildContractExecutionChallengeRequest({
              userId: session.userId,
              walletId: activeWallet.id,
              contractAddress: step.contractAddress,
              abiFunctionSignature: step.abiFunctionSignature,
              abiParameters: step.abiParameters,
              callData: step.callData,
              blockchain: CIRCLE_ARC_MAINNET,
            }),
            session,
          ),
        );
        const txHash = await executeChallenge(challenge);
        if (!txHash) throw new Error('The withdrawal started but could not be confirmed. Check History.');
        const state = await fetchGatewayWithdrawalState('mainnet', activeWallet.address, {
          rpcUrl: getChain('arc-mainnet').rpcUrl,
        });
        await persistGatewayWithdrawal({
          status: 'initiated',
          amountUsdc: String(amountUsdc),
          initiatedAt: Date.now(),
          withdrawalBlock: state.withdrawalBlock,
          txHash,
        });
        await recordBroadcastTx({
          hash: txHash,
          chain: 'arc-mainnet',
          wallet: activeWallet.address,
          type: 'other',
          tokenSymbol: 'USDC',
          tokenAddress: GATEWAY_USDC_ARC,
          amount: String(amountUsdc),
          amountRaw: amountBaseUnits,
          from: activeWallet.address,
          to: gatewayWalletAddress('mainnet'),
          timestamp: Date.now(),
        });
        await refreshUnifiedBalance();
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Could not start the withdrawal. Nothing was moved.';
        setError(msg);
        throw new Error(msg);
      } finally {
        setBusy(false);
      }
    },
    [activeWallet, ensureUser, executeChallenge, persistGatewayWithdrawal, refreshUnifiedBalance, requireReady],
  );

  /** Collect a withdrawal whose delay has passed: a withdraw
   *  challenge (approved in the Circle PIN UI). The USDC lands in
   *  this Circle wallet on Arc. */
  const completeGatewayWithdrawal = useCallback(async (): Promise<string> => {
    requireReady();
    if (!activeWallet) throw new Error('No Circle wallet yet — create one first.');
    const record = await loadWithdrawalRecord();
    if (!record) throw new Error('No withdrawal to collect.');
    setBusy(true);
    setError(null);
    try {
      const state = await fetchGatewayWithdrawalState('mainnet', activeWallet.address, {
        rpcUrl: getChain('arc-mainnet').rpcUrl,
      });
      if (deriveGatewayWithdrawalStatus(state) !== 'ready') {
        throw new Error('Not ready yet — the withdrawal becomes collectable about 7 days after it started.');
      }
      const session = await ensureUser();
      const step = buildGatewayWithdrawalCompleteStep({ network: 'mainnet' });
      const challenge = await createCircleChallenge(
        withLoginAuth(
          buildContractExecutionChallengeRequest({
            userId: session.userId,
            walletId: activeWallet.id,
            contractAddress: step.contractAddress,
            abiFunctionSignature: step.abiFunctionSignature,
            abiParameters: step.abiParameters,
            callData: step.callData,
            blockchain: CIRCLE_ARC_MAINNET,
          }),
          session,
        ),
      );
      const txHash = await executeChallenge(challenge);
      if (!txHash) throw new Error('The withdrawal finished but could not be confirmed. Check History.');
      await persistGatewayWithdrawal(null);
      await recordBroadcastTx({
        hash: txHash,
        chain: 'arc-mainnet',
        wallet: activeWallet.address,
        type: 'other',
        tokenSymbol: 'USDC',
        tokenAddress: GATEWAY_USDC_ARC,
        amount: record.amountUsdc,
        amountRaw: parseUsdcAmount(record.amountUsdc),
        from: gatewayWalletAddress('mainnet'),
        to: activeWallet.address,
        timestamp: Date.now(),
      });
      await refreshUnifiedBalance();
      return txHash;
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Could not collect the withdrawal. Nothing was moved.';
      setError(msg);
      throw new Error(msg);
    } finally {
      setBusy(false);
    }
  }, [activeWallet, ensureUser, executeChallenge, persistGatewayWithdrawal, refreshUnifiedBalance, requireReady]);

  const value = useMemo<CircleState>(
    () => ({
      status,
      statusMessage,
      ready: status === 'ready',
      checking,
      backendConfigured,
      authMethods,
      visibleAuthMethods,
      authMethod,
      loginIdentity,
      emailLogin,
      circleArc,
      circleUsycYield,
      circleProducts,
      signInCredentials,
      linkedMethods,
      userId,
      pinSet,
      wallets,
      walletsLoaded,
      activeWallet,
      busy,
      error,
      unifiedBalance,
      unifiedBalanceLoading,
      gatewayWithdrawal,
      gatewayWithdrawalLoading,
      refreshStatus,
      ensureUser,
      loginWithSocial,
      loginWithEmailStart,
      loginWithEmailVerify,
      loginWithEmailCancel,
      signInWithPin,
      setupPin,
      createWallet,
      refreshWallets,
      sendUsdc,
      createVaultLock,
      refreshUnifiedBalance,
      depositToUnifiedBalance,
      sendUnifiedBalance,
      refreshGatewayWithdrawal,
      initiateGatewayWithdrawal,
      completeGatewayWithdrawal,
      clearError,
    }),
    [
      status, statusMessage, checking, backendConfigured, authMethods, visibleAuthMethods,
      authMethod, loginIdentity, emailLogin, circleArc, circleUsycYield, circleProducts,
      signInCredentials, linkedMethods, userId, pinSet,
      wallets, walletsLoaded, activeWallet, busy, error, unifiedBalance, unifiedBalanceLoading,
      gatewayWithdrawal, gatewayWithdrawalLoading,
      refreshStatus, ensureUser,
      loginWithSocial, loginWithEmailStart, loginWithEmailVerify, loginWithEmailCancel,
      signInWithPin,
      setupPin, createWallet, refreshWallets, sendUsdc, createVaultLock,
      refreshUnifiedBalance, depositToUnifiedBalance, sendUnifiedBalance,
      refreshGatewayWithdrawal, initiateGatewayWithdrawal, completeGatewayWithdrawal, clearError,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCircleWallet(): CircleState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useCircleWallet must be used inside CircleWalletProvider');
  return ctx;
}

/** Non-throwing variant for screens that may render without the
 *  provider (e.g. the vault create screen in tests). */
export function useCircleWalletOptional(): CircleState | null {
  return useContext(Ctx);
}
