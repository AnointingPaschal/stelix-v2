/**
 * Circle User-Controlled Wallets (UCW) — Arc, hybrid with self-custody.
 *
 * Circle UCW is non-custodial MPC: the user holds a key share and every
 * transaction is approved by the user in the Circle PIN / challenge UI.
 * This module is the mobile-side client for it. It NEVER talks to
 * api.circle.com directly and NEVER holds the Circle API key — the API
 * key is server-only. Every Circle call goes through the admin Worker
 * (same base as adminSync.ts, https://stelix-admin.pages.dev by
 * default) at:
 *   POST /api/circle/users        — create / get-or-create a Circle user
 *     for this device (body { userId }: the device UUID — see
 *     getOrCreateCircleDeviceUserId). Returns { userId, circleUserId }.
 *     It does NOT return a session: userToken + encryptionKey come
 *     from POST /api/circle/session (below). The old claim that
 *     /api/circle/users returned a session was wrong — the Worker
 *     never returned one, and the mobile client used to post {} with
 *     no userId at all, so it could never have worked.
 *   POST /api/circle/session      — mint a fresh 60-minute session
 *     for the mapped Circle user: { userId, userToken, encryptionKey }.
 *     Keyed by the same userId -> circle_users mapping; a session is
 *     only ever issued for a userId the device registered.
 *   POST /api/circle/device-token/social — mint a { deviceToken,
 *     deviceEncryptionKey } pair for a Google / Apple / Facebook
 *     login (the SDK's performLogin needs it; the app never mints
 *     one itself — it needs the API key).
 *   POST /api/circle/device-token/email — the same pair for an email
 *     sign-in; Circle also sends the one-time code to the address
 *     (via the SMTP provider set in Console).
 *   POST /api/circle/session/refresh — re-issue a social / email
 *     login session before its 14-day userToken expires (the login
 *     result's userToken + refreshToken go in, a fresh session comes
 *     out; PIN sessions do not use this — they re-mint above).
 *   POST /api/circle/challenges   — create a challenge (PIN, wallet, tx)
 * Mobile challenge types are UPPER_SNAKE (SET_PIN, CREATE_WALLET,
 * TRANSFER, CONTRACT_EXECUTION, SIGN_TYPED_DATA); createCircleChallenge
 * translates them to the Worker's camelCase names (initialize,
 * createWallet, transfer, executeContract, signTypedData) before
 * POSTing. The Worker has no SET_PIN type — PIN setup is its
 * 'initialize' challenge (POST /v1/w3s/user/initialize).
 *   GET  /api/circle/wallets      — list the user's Circle wallets
 *   GET  /api/circle/transactions/:id — poll one transaction
 *   GET  /api/circle/config       — does the backend have Circle set up?
 * Those endpoints exist in the deployed admin Worker (verified
 * 2026-11-29). Until a working Circle key is saved there, every call
 * below fails honestly (see CircleApiError) and the UI says the
 * wallet is not set up yet — it never fakes a wallet.
 *
 * Expo Go gating (read this before touching the imports):
 * The Circle RN SDK (@circle-fin/w3s-pw-react-native-sdk) is a native
 * module — `requireNativeModule('ProgrammablewalletRnSdk')` runs at
 * import time — and Expo Go does not ship it. A STATIC import anywhere
 * in the app graph would crash Expo Go on launch, and a DYNAMIC
 * import does NOT save it either: Metro preloads bundled modules, so
 * the SDK's top-level requireNativeModule ran on launch and crashed
 * Expo Go on 2026-11-27, before any try/catch could run. That is why
 * the package was uninstalled and loadCircleSdk() stubbed on
 * 2026-11-27. On 2026-11-29 the package was re-installed (2.2.9) and
 * the real dynamic import restored for the EAS release APK / dev
 * build, which DOES bundle the native module. Expo Go breakage from
 * the native module is expected and accepted by the user — the EAS
 * build is the supported path. The loader is still dynamic-only and
 * probeCircleSupport() still short-circuits on web / Expo Go /
 * unconfigured BEFORE attempting the import, so the SDK is never
 * loaded where it cannot work. User-facing text never mentions Expo
 * Go, builds, or how anything works (silent rule, 2026-11-29).
 *
 * Web path (2026-11-30): the web build does NOT use the RN SDK at
 * all — it uses Circle's Web SDK (@circle-fin/w3s-pw-web-sdk 1.1.11)
 * behind the same `CircleSdk` interface, loaded from
 * `circleWebSdk.web.ts` (Metro resolves that file instead of
 * `circleWebSdk.ts` on web, so the Web SDK never enters the native
 * bundle). `loadCircleSdk()` branches on `isWebBrowser()` (a real
 * browser tab — `document` exists — so Jest/Node never takes the web
 * branch) and `probeCircleSupport()` now attempts the web SDK load
 * instead of ruling web out. PIN only on web: social / email sign-in
 * need loginConfigs + OAuth redirect rehydration the provider does
 * not have yet (see circleWebSdk.web.ts + the provider's
 * visibleAuthMethods filter).
 *
 * Wallet model: SCA first (2026-11-29, Item 4). NEW Circle wallets
 * are Smart Contract Accounts: the address is counterfactual /
 * deterministic (known immediately, usable to receive funds before
 * any on-chain deployment) and the contract deploys lazily on the
 * wallet's first outbound transaction (that first tx pays the
 * deployment gas; per-tx gas is higher than EOA from contract
 * validation overhead, but on Arc the absolute cost is small).
 * Existing EOA wallets CANNOT be converted — only new wallets are
 * SCA — so the app handles both types side by side: an EOA wallet
 * keeps working exactly as before (see selectActiveCircleWallet).
 * Verified 2026-11-29: D1 circle_users is empty, so no Circle wallet
 * of either type exists yet and the switch is clean.
 *
 * Gas Station (Item 4): sponsorship is a CONSOLE POLICY, not code.
 * There is no SDK call, flag, or per-transaction field for it — the
 * installed SDK 2.2.9 exposes no sponsorship / paymaster option
 * (WalletSdk.init takes only endpoint + appId + settingsManagement;
 * execute takes only challengeIds), and the server challenge bodies
 * carry no paymaster field. Once a wallet is SCA, a Gas Station
 * policy in Console sponsors its gas automatically. Circle Paymaster
 * is NOT an option here: Arc is not on its supported-chain list, and
 * on Arc gas is natively USDC anyway. Full Console checklist + fee
 * model: CIRCLE.md ("Gas Station") and the admin Circle page.
 *
 * Honest Arc economics: on Arc gas is USDC at ~$0.01/tx, and a user
 * who holds USDC to send already holds gas. Gas Station on Arc
 * therefore saves the user ~$0.01 per tx and only truly matters for
 * a user holding a non-USDC token with zero USDC (e.g. locking STX
 * with no USDC for gas). Sponsorship is real but low-value on Arc;
 * the bigger SCA wins are batching (deferred — see CIRCLE.md) and
 * future-proofing, not fee savings.
 *
 * App ID: the user's Circle App ID, d15deb9f-8d3c-5c06-be01-de05897d30ea
 * (supplied 2026-11-27), is the default in DEFAULT_CIRCLE_APP_ID and
 * in app.json extra.circleAppId. An App ID is a public identifier,
 * not a secret. EXPO_PUBLIC_CIRCLE_APP_ID still overrides it when set.
 * The Circle API key is separate, server-only, and never in this repo.
 * Until a working key is saved, the Circle option stays disabled
 * with an honest message — the /api/circle/config probe enforces it.
 *
 * Circle UCW alone CANNOT auto-sell: every transaction needs user
 * approval in the Circle UI. Auto-sell happens only in StelixVault,
 * executed by the keeper (see lib/circleVault.ts). Never claim Circle
 * alone auto-sells.
 */
import { getAdminApiBase } from './adminChains';
import { isNativeApp, kvGet, kvSet } from './storage';
import { withTimeout } from './timeout';
// No import of @circle-fin/w3s-pw-react-native-sdk here — not even a
// type import. Metro preloads the package in Expo Go and its
// top-level requireNativeModule('ProgrammablewalletRnSdk') throws on
// launch. The SDK type is defined locally below instead.

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/** The user's Circle App ID, supplied 2026-11-27.
 *  An App ID is a PUBLIC identifier, not a secret — it is safe to ship
 *  in the app bundle (the Circle API key is the secret, and it lives
 *  server-only in the admin Worker, never here). Do NOT invent any
 *  other App ID: this is the only one. An env var still wins when set,
 *  so a different Circle app can be pointed at without a code change. */
export const DEFAULT_CIRCLE_APP_ID = 'd15deb9f-8d3c-5c06-be01-de05897d30ea';

/** Where to put the Circle App ID (app.json extra.circleAppId). Kept
 *  in sync with DEFAULT_CIRCLE_APP_ID above. */
export const CIRCLE_APP_ID_PLACEHOLDER = DEFAULT_CIRCLE_APP_ID;

/** Sync read: EXPO_PUBLIC_CIRCLE_APP_ID baked into the bundle at build
 *  time (the same process.env pattern as the rest of this codebase),
 *  falling back to the App ID above. */
export function getCircleAppId(): string {
  const v =
    typeof process !== 'undefined'
      ? (process.env as Record<string, string | undefined>).EXPO_PUBLIC_CIRCLE_APP_ID
      : undefined;
  return (v ?? '').trim() || DEFAULT_CIRCLE_APP_ID;
}

/** Async read: app.json extra.circleAppId via expo-constants (dynamic
 *  import — expo-constants is a native module and must never be
 *  statically imported into a Jest / web-safe module). Falls back to
 *  the env var. Returns '' when neither is set. Never throws. */
let extraAppIdCache: string | null | undefined;
export async function getCircleAppIdAsync(): Promise<string> {
  const fromEnv = getCircleAppId();
  if (fromEnv) return fromEnv;
  if (extraAppIdCache !== undefined) return extraAppIdCache ?? '';
  try {
    const mod = await withTimeout(
      import('expo-constants'),
      10_000,
      'expo-constants dynamic import',
    );
    const extra = (mod as unknown as { default?: { expoConfig?: { extra?: Record<string, unknown> } } })
      .default?.expoConfig?.extra;
    const v = extra && typeof extra.circleAppId === 'string' ? extra.circleAppId.trim() : '';
    extraAppIdCache = v;
    return v;
  } catch {
    extraAppIdCache = '';
    return '';
  }
}

/** Test escape hatch for the expo-constants cache. */
export function clearCircleAppIdCache(): void {
  extraAppIdCache = undefined;
}

/** True when a Circle App ID is configured (env var or app.json extra).
 *  `appId` is an injectable override for tests; production passes none. */
export function isCircleConfigured(appId?: string): boolean {
  return (appId ?? getCircleAppId()).trim() !== '';
}

/** The Circle SDK talks to Circle's API through the SDK's own endpoint.
 *  The mobile app never calls it directly — only WalletSdk.init does,
 *  after the native module loads. */
export const CIRCLE_SDK_ENDPOINT = 'https://api.circle.com';

// ---------------------------------------------------------------------------
// Runtime support detection — pure decision + async probe
// ---------------------------------------------------------------------------

/** Circle availability states. 'ready' is the ONLY state in which a
 *  Circle wallet can be created or used. */
export type CircleStatus =
  | 'checking'
  | 'web'
  | 'expo-go'
  | 'not-configured'
  | 'sdk-missing'
  | 'ready';

export const CIRCLE_STATUS_MESSAGES: Record<CircleStatus, string> = {
  checking: 'Checking…',
  // Web without a working Web SDK: same plain line as every other
  // unavailable state (silent rule — never names the platform).
  web: 'This wallet is not available right now.',
  'expo-go':
    'This wallet is not available right now.',
  'not-configured':
    'This wallet is not available right now.',
  'sdk-missing':
    'This wallet is not available right now.',
  // Ready renders nothing: the screen never names the service or its
  // setup state (silent rule) — the card just shows the wallet.
  ready: '',
};

/**
 * Pure support decision, unit-tested. Order matters: Expo Go is
 * ruled out before anything else, so the native SDK is never even
 * attempted there. Web is ready when the Web SDK loaded (PIN path,
 * 2026-11-30) and unavailable when it did not — the web build no
 * longer rules itself out.
 */
export function decideCircleSupport(args: {
  isWeb: boolean;
  isExpoGo: boolean;
  configured: boolean;
  sdkAvailable: boolean;
}): { status: CircleStatus; message: string } {
  if (args.isWeb) {
    return args.sdkAvailable
      ? { status: 'ready', message: CIRCLE_STATUS_MESSAGES.ready }
      : { status: 'web', message: CIRCLE_STATUS_MESSAGES.web };
  }
  if (args.isExpoGo) return { status: 'expo-go', message: CIRCLE_STATUS_MESSAGES['expo-go'] };
  if (!args.configured) return { status: 'not-configured', message: CIRCLE_STATUS_MESSAGES['not-configured'] };
  if (!args.sdkAvailable) return { status: 'sdk-missing', message: CIRCLE_STATUS_MESSAGES['sdk-missing'] };
  return { status: 'ready', message: CIRCLE_STATUS_MESSAGES.ready };
}

/**
 * True on the web build. Native detection is `navigator.product ===
 * 'ReactNative'` (see lib/storage.ts) — no react-native import, so
 * this stays loadable in Jest/Node and on web.
 */
export function isWebRuntime(): boolean {
  return !isNativeApp();
}

/**
 * True in a real browser tab running the web build. False on native
 * AND under Jest/Node (no `document` there) — so the Web SDK load in
 * loadCircleSdk() is never attempted in tests, where the mocked RN
 * SDK is what loadCircleSdk() must return.
 */
export function isWebBrowser(): boolean {
  return isWebRuntime() && typeof document !== 'undefined';
}

/**
 * True inside Expo Go. The check is `Constants.executionEnvironment
 * === 'storeClient'` (Expo Go), read via a dynamic import of
 * expo-constants with a 10s bound. Cached per launch. Never throws:
 * any failure means "unknown" (false) — the SDK load below is the
 * second line of defence and also fails safely on Expo Go.
 */
let expoGoCache: boolean | null = null;
export async function detectExpoGo(): Promise<boolean> {
  if (expoGoCache !== null) return expoGoCache;
  try {
    const mod = await withTimeout(
      import('expo-constants'),
      10_000,
      'expo-constants dynamic import',
    );
    const c = (mod as unknown as { default?: Record<string, unknown> }).default ?? {};
    const env = c.executionEnvironment;
    const ownership = c.appOwnership;
    const isGo = env === 'storeClient' || ownership === 'expo';
    expoGoCache = isGo;
    return isGo;
  } catch {
    expoGoCache = false;
    return false;
  }
}

/** Test escape hatch for the Expo Go cache. */
export function clearExpoGoCache(): void {
  expoGoCache = null;
}

// ---------------------------------------------------------------------------
// Native SDK loader — real dynamic import (restored 2026-11-29)
// ---------------------------------------------------------------------------

/** Structural shape of the Circle SDK, defined locally — no SDK import.
 *  `execute` is the real SDK's callback style (userToken,
 *  encryptionKey, challengeIds, onSuccess, onError), as used by
 *  src/store/CircleWalletContext.tsx — NOT a promise. Verified against
 *  the installed 2.2.9 package (node_modules build/WalletSdk.d.ts,
 *  build/types.d.ts): the named export `WalletSdk` has
 *  init({ endpoint, appId }), execute(userToken, encryptionKey,
 *  challengeIds, onSuccess, onError) and setBiometricsPin, and its
 *  SuccessResult is { result: { status, data?: { txHash?,
 *  signedTransaction? } } } — exactly this shape. The real
 *  setBiometricsPin takes success/error callbacks (not a promise);
 *  nothing in the app calls it — PIN setup goes through a SET_PIN
 *  challenge + execute() — so the Promise form here is unused.
 *
 *  Social / email login (Item 3, 2026-11-29) uses the same callback
 *  style: performLogin(provider, deviceToken, deviceEncryptionKey,
 *  onSuccess, onError) and verifyOTP(otpToken, deviceToken,
 *  deviceEncryptionKey, onSuccess, onError), both resolving with a
 *  LoginResult { userToken?, encryptionKey?, refreshToken?, oauthInfo? }.
 *  There is NO appSettings / loginConfigs / setAuthentication on the
 *  React Native SDK — those are Web-SDK-only. verifyOTP takes the
 *  code the user typed as its first argument (explicit-code path):
 *  the native bridge (Android .kt / iOS .swift in the installed
 *  2.2.9 package) forwards otpToken straight to Circle's native
 *  verifyOTP with no OTP-input UI of its own — the app must collect
 *  the code and pass it. No SET_PIN / PIN challenge is needed for
 *  social/email users. */
export interface CircleLoginResult {
  userToken?: string;
  encryptionKey?: string;
  refreshToken?: string;
  oauthInfo?: {
    provider?: string;
    socialUserUUID?: string;
    socialUserInfo?: { name?: string; email?: string; phone?: string };
  };
}

/** The SDK's error shape for login calls: Circle login failures
 *  carry a numeric code as a string (e.g. '155720'). */
export interface CircleLoginError {
  code?: string | number;
  errorString?: string;
  message: string;
}

/** Social providers the React Native SDK supports (its SocialProvider
 *  enum: Google / Facebook / Apple). */
export type CircleSocialProvider = 'Google' | 'Facebook' | 'Apple';

/** Circle auth methods, keyed the way the Worker serves them in GET
 *  /api/circle/config `authMethods`. */
export type CircleAuthMethod = 'pin' | 'google' | 'apple' | 'facebook' | 'emailOtp';
export interface CircleAuthMethods {
  pin: boolean;
  google: boolean;
  apple: boolean;
  facebook: boolean;
  emailOtp: boolean;
}
/** Defaults when the backend serves no flags (or an old backend):
 *  PIN only — a social / email button is never shown on a guess. */
export const DEFAULT_CIRCLE_AUTH_METHODS: CircleAuthMethods = {
  pin: true,
  google: false,
  apple: false,
  facebook: false,
  emailOtp: false,
};
/** Button labels, in the order the sign-in list renders them. */
export const CIRCLE_AUTH_METHOD_LABELS: Record<CircleAuthMethod, string> = {
  pin: 'PIN',
  google: 'Google',
  apple: 'Apple',
  facebook: 'Facebook',
  emailOtp: 'Email',
};

export interface CircleExecuteResult {
  result: {
    status: string;
    // txHash / signedTransaction for transaction challenges;
    // `signature` for SIGN_TYPED_DATA challenges (the EIP-712
    // signature, delivered ONLY to the device in this result — the
    // server never sees it, so the app must capture it here and
    // POST it to the Gateway API itself).
    data?: { txHash?: string; signedTransaction?: string; signature?: string };
  };
}
export interface CircleSdk {
  init: (config: { endpoint: string; appId: string }) => Promise<void>;
  execute: (
    userToken: string,
    encryptionKey: string,
    challengeIds: string[],
    onSuccess: (result: CircleExecuteResult) => void,
    onError: (err: { message?: string }) => void,
  ) => void;
  setBiometricsPin: (userToken: string, encryptionKey: string) => Promise<unknown>;
  /** Stable device id for this install (the device-token endpoints
   *  take it). Prefer getDeviceId() — see getCircleSdkDeviceId. */
  deviceId: string;
  getDeviceId: () => string;
  performLogin: (
    provider: CircleSocialProvider,
    deviceToken: string,
    deviceEncryptionKey: string,
    onSuccess: (result: CircleLoginResult) => void,
    onError: (err: CircleLoginError) => void,
  ) => void;
  verifyOTP: (
    otpToken: string,
    deviceToken: string,
    deviceEncryptionKey: string,
    onSuccess: (result: CircleLoginResult) => void,
    onError: (err: CircleLoginError) => void,
  ) => void;
  performLogout: (
    provider: CircleSocialProvider,
    onComplete: () => void,
    onError: (err: CircleLoginError) => void,
  ) => void;
}

let sdkPromise: Promise<CircleSdk | null> | null = null;

/**
 * Load the Circle SDK with a dynamic import — never a static one, so
 * the SDK stays out of the app graph until this runs. On the web
 * build this loads the Circle Web SDK instead (see
 * circleWebSdk.web.ts); on native it loads the RN SDK's named
 * export `WalletSdk` (verified in 2.2.9); the default export is the
 * raw native module and is NOT used.
 *
 * Returns null (never throws) when the native module is absent or
 * the import fails — the caller reports 'sdk-missing' honestly.
 * probeCircleSupport() short-circuits on Expo Go / unconfigured
 * BEFORE calling this, so the import is never attempted there; on
 * web it attempts the Web SDK load instead of ruling web out.
 *
 * Known limit, accepted by the user: Metro preloads bundled modules,
 * so in Expo Go the SDK's top-level requireNativeModule can still run
 * at launch even though this import is dynamic — Expo Go is not a
 * supported path for Circle; the EAS build is. `loader` is an
 * injectable import for tests (the real SDK native module cannot
 * load under Jest — see the jest.mock in __tests__/circle.test.ts).
 */
export function loadCircleSdk(
  loader?: () => Promise<unknown>,
): Promise<CircleSdk | null> {
  if (sdkPromise) return sdkPromise;
  sdkPromise = (async (): Promise<CircleSdk | null> => {
    try {
      // Web build in a real browser tab: the Web SDK, behind the
      // same CircleSdk interface. isWebBrowser() is false under
      // Jest/Node (no document), so tests still take the RN path
      // below and get the mocked WalletSdk.
      if (!loader && isWebBrowser()) {
        const { loadWebCircleSdk } = await import('./circleWebSdk');
        return loadWebCircleSdk();
      }
      const mod = loader
        ? await loader()
        : await import('@circle-fin/w3s-pw-react-native-sdk');
      const candidate =
        (mod as { WalletSdk?: unknown } | null | undefined)?.WalletSdk ??
        (mod as { default?: unknown } | null | undefined)?.default ??
        mod;
      if (
        candidate &&
        typeof (candidate as CircleSdk).init === 'function' &&
        typeof (candidate as CircleSdk).execute === 'function'
      ) {
        return candidate as unknown as CircleSdk;
      }
      return null;
    } catch {
      return null;
    }
  })();
  return sdkPromise;
}

/** Test escape hatch for the SDK loader cache. */
export function clearCircleSdkCache(): void {
  sdkPromise = null;
}

/** Initialise the loaded SDK with the App ID. Call once, after
 *  loadCircleSdk() returns non-null. Throws when the App ID is empty
 *  or init rejects — the caller surfaces it honestly. */
export async function initCircleSdk(sdk: CircleSdk, appId: string): Promise<void> {
  const id = appId.trim();
  if (!id) throw new Error('Circle could not start. Try again.');
  await sdk.init({ endpoint: CIRCLE_SDK_ENDPOINT, appId: id });
}

/**
 * Full async probe used by the Circle provider on mount. Never throws:
 * any failure lands on a non-'ready' status with an honest message.
 * Injectable detectors keep it unit-testable without loading the SDK.
 */
export async function probeCircleSupport(deps?: {
  isWeb?: () => boolean;
  isExpoGo?: () => Promise<boolean>;
  getAppId?: () => Promise<string>;
  loadSdk?: () => Promise<CircleSdk | null>;
}): Promise<{ status: CircleStatus; message: string; appId: string }> {
  const isWeb = deps?.isWeb ? deps.isWeb() : isWebRuntime();
  const isExpoGo = deps?.isExpoGo ? await deps.isExpoGo() : await detectExpoGo();
  const appId = deps?.getAppId ? await deps.getAppId() : await getCircleAppIdAsync();
  const configured = isCircleConfigured(appId);
  // Short-circuit BEFORE the SDK load for the terminal states (Expo
  // Go, unconfigured). 'sdk-missing' means "try loading", and 'web'
  // means "web, SDK not yet attempted" — the Web SDK may still load,
  // so web proceeds to the load below instead of ruling itself out.
  const early = decideCircleSupport({ isWeb, isExpoGo, configured, sdkAvailable: false });
  if (early.status !== 'sdk-missing' && early.status !== 'web') return { ...early, appId };
  const sdk = deps?.loadSdk ? await deps.loadSdk() : await loadCircleSdk();
  const decided = decideCircleSupport({ isWeb, isExpoGo, configured, sdkAvailable: sdk !== null });
  if (decided.status === 'ready' && sdk) {
    try {
      await initCircleSdk(sdk, appId);
    } catch {
      return {
        status: 'sdk-missing',
        message: 'Circle could not start. Try again.',
        appId,
      };
    }
  }
  return { ...decided, appId };
}

// ---------------------------------------------------------------------------
// Admin Worker API client — the ONLY Circle backend the app talks to
// ---------------------------------------------------------------------------

export class CircleApiError extends Error {
  status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'CircleApiError';
    this.status = status;
  }
}

const CIRCLE_API_TIMEOUT_MS = 15_000;

/** This wallet is not set up yet — the honest message every Circle
 *  call surfaces until the setup is live. */
export const CIRCLE_BACKEND_NOT_READY_MESSAGE =
  'This wallet is not set up yet. Please check back later.';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/**
 * One call to the wallet service. Never throws a raw fetch error: any
 * failure becomes a CircleApiError with a message safe to show the
 * user. A 404 / 501 means the service does not exist yet — that is
 * reported as "not set up yet", never as a wallet error.
 */
export async function circleApi<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${getAdminApiBase()}${path}`;
  let res: Response;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CIRCLE_API_TIMEOUT_MS);
    try {
      res = await fetch(url, {
        ...init,
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    throw new CircleApiError(
      'Could not connect. Check your connection and try again.',
    );
  }
  if (res.status === 404 || res.status === 501) {
    throw new CircleApiError(CIRCLE_BACKEND_NOT_READY_MESSAGE, res.status);
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // Non-JSON error body — fall through to the status check below.
  }
  if (!res.ok) {
    const msg =
      isRecord(body) && typeof body.error === 'string' && body.error.trim() !== ''
        ? body.error
        : isRecord(body) && typeof body.message === 'string' && body.message.trim() !== ''
          ? body.message
          : `Circle request failed (HTTP ${res.status}).`;
    throw new CircleApiError(msg, res.status);
  }
  return body as T;
}

// ---------------------------------------------------------------------------
// Types — Circle user, wallets, challenges, transactions
// ---------------------------------------------------------------------------

/** Circle user session. userToken + encryptionKey are SESSION secrets:
 *  keep them in memory only (the provider holds them in state), never
 *  persist them to kv / SecureStore / logs. The backend issues a fresh
 *  userToken per session (POST /api/circle/session, 60 minutes).
 *  `issuedAt` is set by createCircleSession (device clock) so the
 *  provider can refresh before the token expires.
 *
 *  Social / email sessions (Item 3, 2026-11-29) come from the SDK
 *  login result instead: the userToken lasts 14 days and the result
 *  also carries a `refreshToken` — the provider refreshes via POST
 *  /api/circle/session/refresh after 13 days, or the user signs in
 *  again. `authMethod` tells the provider which kind of session this
 *  is ('pin' = the 60-minute minted session; 'social' / 'email' = a
 *  login session). No SET_PIN challenge is needed for social/email
 *  users: they authenticate with their provider / code, not a PIN. */
export interface CircleUserSession {
  userId: string;
  userToken: string;
  encryptionKey: string;
  issuedAt?: number;
  /** Login-session refresh token (social / email only). In-memory
   *  only, like the userToken — never persisted. */
  refreshToken?: string;
  authMethod?: 'pin' | 'social' | 'email';
}

/** A registered Circle user (POST /api/circle/users): the device
 *  userId and Circle's own id for it. No session secrets here. */
export interface CircleUserRecord {
  userId: string;
  circleUserId: string;
}

/** Circle wallet account types. New wallets are SCA (see
 *  CIRCLE_NEW_WALLET_ACCOUNT_TYPE); 'EOA' is the legacy type for
 *  wallets created before the 2026-11-29 switch — none exist yet, but
 *  an EOA wallet keeps working side by side with SCA wallets. */
export type CircleAccountType = 'EOA' | 'SCA';

/** The account type new Circle wallets are created as. The Worker
 *  passes it through to Circle (initialize + createWallet); older
 *  backends ignore it and create EOA, so the app never assumes the
 *  created wallet is SCA — it reads the type back from the wallet
 *  list (parseCircleWallets). */
export const CIRCLE_NEW_WALLET_ACCOUNT_TYPE: CircleAccountType = 'SCA';

/** True when the wallet is a Smart Contract Account. */
export function isCircleScaWallet(
  wallet: { accountType?: string } | null | undefined,
): boolean {
  return wallet?.accountType === 'SCA';
}

/**
 * Pick the Circle wallet in use, pure and unit-tested. Both account
 * types live side by side: prefer an Arc SCA wallet (what new
 * wallets are), then an Arc EOA wallet (legacy — keeps working),
 * then any Arc wallet, then the first wallet of any chain. Returns
 * null when there are no wallets.
 */
export function selectActiveCircleWallet(wallets: CircleWallet[]): CircleWallet | null {
  return (
    wallets.find((w) => w.blockchain === CIRCLE_ARC_MAINNET && w.accountType === 'SCA') ??
    wallets.find((w) => w.blockchain === CIRCLE_ARC_MAINNET && w.accountType === 'EOA') ??
    wallets.find((w) => w.blockchain === CIRCLE_ARC_MAINNET) ??
    wallets[0] ??
    null
  );
}

export interface CircleWallet {
  id: string;
  address: string;
  /** Circle blockchain id, e.g. 'ARC' (Arc Mainnet). */
  blockchain: string;
  state: string;
  /** 'SCA' for wallets created since 2026-11-29, 'EOA' for legacy
   *  wallets. parseCircleWallets normalises anything else to 'EOA'. */
  accountType: CircleAccountType;
}

export type CircleChallengeType =
  | 'SET_PIN'
  | 'CREATE_WALLET'
  | 'TRANSFER'
  | 'CONTRACT_EXECUTION'
  | 'SIGN_TYPED_DATA';

export interface CircleChallenge {
  challengeId: string;
  /** The challenge type the backend created. */
  type: CircleChallengeType;
}

export interface CircleConfigResponse {
  configured: boolean;
  /** True when the backend has a Circle App ID + API key. */
  appIdConfigured?: boolean;
  /** Blockchains the backend allows Circle wallets on, e.g. ['ARC']. */
  blockchains?: string[];
  /** Sign-in methods the admin switched on to mirror Circle Console.
   *  Absent on old backends — the caller falls back to PIN-only. */
  authMethods?: CircleAuthMethods;
  /** Sign-in credentials the admin saved (Admin → Circle → Sign-in
   *  credentials). Public identifiers + a presence map for the
   *  secrets — never a secret value. Absent on old backends. The
   *  app reads these for display / diagnostics only: the Circle
   *  native SDK takes no client IDs at runtime (it reads its own
   *  bundled config — google-services.json, strings.xml, the
   *  entitlements), so no field here configures a sign-in on the
   *  phone. See parseCircleSignInCredentials. */
  credentials?: CircleSignInCredentials;
}

// ---------------------------------------------------------------------------
// Linked sign-in methods (Task 1b, 2026-11-30) — redundancy across
// sign-ins, recorded on this device only.
//
// The Circle RN SDK 2.2.9 has NO link / unlink / add-auth-method API
// (verified in node_modules/@circle-fin/w3s-pw-react-native-sdk — the
// IWalletSdk surface is init / setSecurityQuestions / execute /
// verifyOTP / performLogin / performLogout / setBiometricsPin / … —
// no link or unlink), and Circle's server device-token endpoints
// take no userId, so a social / email sign-in resolves to a DIFFERENT
// Circle user (and a different wallet set) than the PIN device user.
// "Linking" therefore cannot attach a second method to the SAME
// Circle wallet. What the app CAN do honestly: remember, per device,
// which sign-in methods have successfully signed in here, so the
// user can switch between them when one is later switched off —
// each method opens its own wallet, and the Settings screen says so
// plainly before the user taps. performLogout only logs out of a
// provider session; it does not remove a method, so there is no
// Unlink action — the Settings copy says how to stop offering a
// method instead (switch it off in Circle Console).
// ---------------------------------------------------------------------------

/** One sign-in method this device has successfully used for Circle.
 *  `label` is the human identity (provider name, or the email
 *  address for email OTP) — never a token, secret or full user id. */
export interface CircleLinkedMethod {
  method: CircleAuthMethod;
  label: string;
  linkedAt: number;
}

/** kv key for the linked-methods list (identities only — no secrets). */
export const CIRCLE_LINKED_METHODS_KEY = 'stelix.circle.linkedMethods.v1';

/** Render order for the Settings sign-in list: PIN first, then the
 *  providers, then email. */
export const CIRCLE_LINKED_METHOD_ORDER: CircleAuthMethod[] = ['pin', 'google', 'apple', 'facebook', 'emailOtp'];

/** Parse a stored linked-methods list. Tolerant: a missing, corrupt
 *  or mistyped value parses as [] — a bad stored list never blanks
 *  the Settings screen. Unknown methods are dropped. */
export function parseLinkedMethods(raw: unknown): CircleLinkedMethod[] {
  if (!Array.isArray(raw)) return [];
  const out: CircleLinkedMethod[] = [];
  for (const item of raw as unknown[]) {
    if (!isRecord(item)) continue;
    const method = item.method;
    if (method !== 'pin' && method !== 'google' && method !== 'apple' && method !== 'facebook' && method !== 'emailOtp') continue;
    const label = typeof item.label === 'string' && item.label.trim() !== '' ? item.label.trim() : CIRCLE_AUTH_METHOD_LABELS[method as CircleAuthMethod];
    const linkedAt = typeof item.linkedAt === 'number' && Number.isFinite(item.linkedAt) ? item.linkedAt : 0;
    out.push({ method: method as CircleAuthMethod, label, linkedAt });
  }
  out.sort((a, b) => CIRCLE_LINKED_METHOD_ORDER.indexOf(a.method) - CIRCLE_LINKED_METHOD_ORDER.indexOf(b.method));
  return out;
}

/** Record a successful sign-in with `method` (pure list transform):
 *  upserts the method (refreshing its label + time), keeps the render
 *  order, and never duplicates. The provider persists the result. */
export function recordLinkedMethod(
  list: CircleLinkedMethod[],
  method: CircleAuthMethod,
  label: string,
  now: number = Date.now(),
): CircleLinkedMethod[] {
  const clean = label.trim() !== '' ? label.trim() : CIRCLE_AUTH_METHOD_LABELS[method];
  const next = list.filter((m) => m.method !== method);
  next.push({ method, label: clean, linkedAt: now });
  next.sort((a, b) => CIRCLE_LINKED_METHOD_ORDER.indexOf(a.method) - CIRCLE_LINKED_METHOD_ORDER.indexOf(b.method));
  return next;
}

// ---------------------------------------------------------------------------
// Sign-in credentials (Task 3, 2026-11-30) — what the admin saved for
// each sign-in method, served in GET /api/circle/config `credentials`.
//
// BUILD-TIME vs RUNTIME — read this before assuming an admin field
// makes a method work on the phone:
// - Google Web client ID: the native Google sign-in reads it from the
//   BUNDLED google-services.json (Android) / GoogleService-Info.plist
//   (iOS) — the RN SDK's performLogin takes no client ID. The admin
//   field records the value so the admin page and Console stay in
//   sync; it does NOT replace the Firebase files, and the same value
//   must also be pasted in Circle Console (Social Logins → Google).
// - Facebook App ID / Client Token: baked into Android strings.xml
//   at prebuild (FACEBOOK_APP_ID / FACEBOOK_CLIENT_TOKEN env) and the
//   iOS AppDelegate FBSDK wiring. The admin fields record them; a
//   fresh EAS build with those env vars is still required.
// - Apple Services ID: used ONLY in Circle Console (Social Logins →
//   Apple). No native file needs it; the admin field records it.
// - SMTP host / port / username / password: the OTP email is sent by
//   CIRCLE, from the SMTP provider configured in Circle Console
//   (Social Logins → Email OTP). The app never sends email. The
//   admin fields record what was configured in Console.
// The app therefore stores these values for display / diagnostics
// only and never passes them to the SDK. Secrets are never served:
// `present` says only whether a secret is saved.
// ---------------------------------------------------------------------------

/** Sign-in credentials as served by GET /api/circle/config. All
 *  values are public identifiers except the `present` map, which
 *  reports only whether each secret is saved — never the value. */
export interface CircleSignInCredentials {
  googleWebClientId: string | null;
  facebookAppId: string | null;
  appleServicesId: string | null;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpUsername: string | null;
  present: {
    googleWebClientId: boolean;
    facebookAppId: boolean;
    facebookClientToken: boolean;
    appleServicesId: boolean;
    smtpHost: boolean;
    smtpPassword: boolean;
  };
}

/** Parse the `credentials` object from a GET /api/circle/config
 *  body. Returns null when absent or malformed — the caller treats
 *  that as "no credentials saved", never as a guess. */
export function parseCircleSignInCredentials(body: unknown): CircleSignInCredentials | null {
  if (!isRecord(body)) return null;
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
  const portRaw = body.smtpPort;
  const port =
    typeof portRaw === 'number' && Number.isInteger(portRaw) && portRaw > 0 && portRaw <= 65535
      ? portRaw
      : null;
  const presentRaw = isRecord(body.present) ? body.present : {};
  const present = {
    googleWebClientId: presentRaw.googleWebClientId === true,
    facebookAppId: presentRaw.facebookAppId === true,
    facebookClientToken: presentRaw.facebookClientToken === true,
    appleServicesId: presentRaw.appleServicesId === true,
    smtpHost: presentRaw.smtpHost === true,
    smtpPassword: presentRaw.smtpPassword === true,
  };
  return {
    googleWebClientId: str(body.googleWebClientId),
    facebookAppId: str(body.facebookAppId),
    appleServicesId: str(body.appleServicesId),
    smtpHost: str(body.smtpHost),
    smtpPort: port,
    smtpUsername: str(body.smtpUsername),
    present,
  };
}

/** Parse a POST /api/circle/session body. Returns null on wrong shape. */
export function parseCircleUserSession(body: unknown): CircleUserSession | null {
  if (!isRecord(body)) return null;
  const userId = typeof body.userId === 'string' ? body.userId : typeof body.id === 'string' ? body.id : null;
  const userToken = typeof body.userToken === 'string' ? body.userToken : null;
  const encryptionKey = typeof body.encryptionKey === 'string' ? body.encryptionKey : null;
  if (!userId || !userToken || !encryptionKey) return null;
  return { userId, userToken, encryptionKey };
}

/** Parse a POST /api/circle/users body. Returns null on wrong shape. */
export function parseCircleUser(body: unknown): CircleUserRecord | null {
  if (!isRecord(body)) return null;
  const userId = typeof body.userId === 'string' ? body.userId : null;
  const circleUserId =
    typeof body.circleUserId === 'string' ? body.circleUserId : typeof body.id === 'string' ? body.id : null;
  if (!userId || !circleUserId) return null;
  return { userId, circleUserId };
}

/** The Worker's camelCase challenge names, keyed by the mobile
 *  UPPER_SNAKE names the builders use. */
export const WORKER_CHALLENGE_TYPE: Record<CircleChallengeType, string> = {
  SET_PIN: 'initialize',
  CREATE_WALLET: 'createWallet',
  TRANSFER: 'transfer',
  CONTRACT_EXECUTION: 'executeContract',
  SIGN_TYPED_DATA: 'signTypedData',
};

/** Parse a POST /api/circle/challenges body. Returns null on wrong
 *  shape — including an UNKNOWN challenge type. An unknown type used
 *  to silently map to CREATE_WALLET, which could have executed the
 *  wrong challenge; it now rejects honestly instead. Accepts both
 *  the mobile UPPER_SNAKE names and the Worker's camelCase names. */
export function parseCircleChallenge(body: unknown): CircleChallenge | null {
  if (!isRecord(body)) return null;
  const challengeId =
    typeof body.challengeId === 'string' ? body.challengeId : typeof body.id === 'string' ? body.id : null;
  if (!challengeId) return null;
  const rawType = typeof body.type === 'string' ? body.type : null;
  if (!rawType) return null;
  const known: CircleChallengeType[] = ['SET_PIN', 'CREATE_WALLET', 'TRANSFER', 'CONTRACT_EXECUTION', 'SIGN_TYPED_DATA'];
  if ((known as string[]).includes(rawType)) return { challengeId, type: rawType as CircleChallengeType };
  const fromWorker = (Object.keys(WORKER_CHALLENGE_TYPE) as CircleChallengeType[]).find(
    (k) => WORKER_CHALLENGE_TYPE[k] === rawType,
  );
  if (!fromWorker) return null;
  return { challengeId, type: fromWorker };
}

/** Parse a GET /api/circle/wallets body (array, or { wallets: [...] }).
 *  accountType is normalised: 'SCA' stays SCA, anything else
 *  (missing, 'EOA', or an unknown value from an old backend) becomes
 *  'EOA' — a wallet is only treated as SCA when Circle says so. */
export function parseCircleWallets(body: unknown): CircleWallet[] {
  const list = Array.isArray(body) ? body : isRecord(body) && Array.isArray(body.wallets) ? body.wallets : [];
  const out: CircleWallet[] = [];
  for (const item of list as unknown[]) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === 'string' ? item.id : typeof item.walletId === 'string' ? item.walletId : null;
    const address = typeof item.address === 'string' ? item.address : null;
    if (!id || !address) continue;
    out.push({
      id,
      address,
      blockchain: typeof item.blockchain === 'string' ? item.blockchain : 'ARC',
      state: typeof item.state === 'string' ? item.state : 'LIVE',
      accountType: item.accountType === 'SCA' ? 'SCA' : 'EOA',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Backend calls — create user / challenge / wallets / transaction / config
// ---------------------------------------------------------------------------

/** POST /api/circle/users — create (or get-or-create) the Circle user
 *  for this device. `userId` is the device id from
 *  getOrCreateCircleDeviceUserId() — a UUID the device generated, so
 *  Circle's "userId should be a UUID" rule holds and no two devices
 *  collide. Returns the mapping only ({ userId, circleUserId }): the
 *  session comes from createCircleSession() below. Throws
 *  CircleApiError when the backend is not live yet. */
export async function createCircleUser(userId: string): Promise<CircleUserRecord> {
  if (!userId || userId.trim().length < 5) {
    throw new CircleApiError('Circle could not start. Try again.');
  }
  const body = await circleApi<unknown>('/api/circle/users', {
    method: 'POST',
    body: JSON.stringify({ userId: userId.trim() }),
  });
  const record = parseCircleUser(body);
  if (!record) throw new CircleApiError('Circle did not respond as expected. No wallet was created.');
  return record;
}

/** POST /api/circle/session — mint a fresh 60-minute session
 *  (userToken + encryptionKey) for the Circle user mapped to this
 *  device's userId. The token + key live in memory only (see
 *  CircleUserSession). Throws CircleApiError when the user is not
 *  registered yet (create it first) or the backend is not live. */
export async function createCircleSession(userId: string): Promise<CircleUserSession> {
  const body = await circleApi<unknown>('/api/circle/session', {
    method: 'POST',
    body: JSON.stringify({ userId: userId.trim() }),
  });
  const session = parseCircleUserSession(body);
  if (!session) throw new CircleApiError('Circle did not respond as expected. Try again.');
  return { ...session, issuedAt: Date.now(), authMethod: 'pin' };
}

// ---------------------------------------------------------------------------
// Social / email sign-in (Item 3, 2026-11-29).
//
// Flow: (1) the app loads the SDK and reads its device id, (2) the
// Worker mints a { deviceToken, deviceEncryptionKey } pair for it
// (POST /api/circle/device-token/social or .../email — API-key-gated,
// so the app never mints one itself), (3) the SDK runs performLogin
// (social: the provider sheet opens on the phone) or verifyOTP (the
// user types the 6-digit code Circle emailed them — the app collects
// the code and passes it; the SDK does NOT prompt for it), (4) the
// LoginResult carries a 14-day userToken + encryptionKey +
// refreshToken, held in memory only, and the session works with the
// SAME challenge/execute flow as a PIN session afterwards — no
// SET_PIN challenge is needed. (5) Before the 14 days run out, the
// provider refreshes via POST /api/circle/session/refresh.
//
// Mapping: social/email users have NO pre-registered external userId,
// so POST /api/circle/users is bypassed for them. Resolution is by
// the login session's userToken instead: challenges carry it (the
// Worker uses it as the X-User-Token) and wallet listing sends it in
// the X-Circle-User-Token header — the token itself identifies the
// user to Circle. The derived key below (social:<provider>:<uuid> /
// email:<address>) is only the app's local label for the session and
// the Worker's audit trail; it is never registered with Circle as a
// user, and Circle's own user id for these users is never exposed by
// the login result, so it is never stored anywhere.
// ---------------------------------------------------------------------------

/** Circle login failures that mean "this sign-in method is not set
 *  up" (Console method not enabled, or its native setup missing):
 *  155720 socialLoginFailed, 155721 loginInfoMissing. The provider
 *  hides the method that fails with one of these instead of
 *  retry-looping it. Any other error is a plain failure. */
export const CIRCLE_LOGIN_METHOD_FAILED_CODES = ['155720', '155721'] as const;

export function isCircleLoginMethodError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  if (code === undefined || code === null) return false;
  return (CIRCLE_LOGIN_METHOD_FAILED_CODES as readonly string[]).includes(String(code));
}

/** The SDK's stable device id for this install. getDeviceId() is the
 *  documented accessor; the `deviceId` property is the fallback.
 *  Returns '' when neither yields one — the caller refuses honestly. */
export function getCircleSdkDeviceId(sdk: CircleSdk): string {
  try {
    const fromFn = typeof sdk.getDeviceId === 'function' ? sdk.getDeviceId() : '';
    if (typeof fromFn === 'string' && fromFn.trim() !== '') return fromFn.trim();
  } catch {
    // Fall through to the property.
  }
  return typeof sdk.deviceId === 'string' ? sdk.deviceId.trim() : '';
}

/** A fresh UUID v4 for an idempotencyKey (one per device-token /
 *  refresh request, so a retry never mints twice). */
export function newCircleIdempotencyKey(): string {
  return newCircleDeviceUserId();
}

/** The app's local label for a logged-in user, derived from the
 *  login result: `social:<provider>:<socialUserUUID>` or
 *  `email:<address>`. Returns null when the result carries neither
 *  (the caller then falls back to the device user id). This is NOT a
 *  Circle user id and is never sent to Circle as one. */
export function deriveCircleLoginUserId(login: {
  provider?: string;
  socialUserUUID?: string;
  email?: string;
}): string | null {
  const uuid = (login.socialUserUUID ?? '').trim();
  const provider = (login.provider ?? '').trim();
  if (uuid !== '' && provider !== '') return `social:${provider}:${uuid}`;
  const email = (login.email ?? '').trim().toLowerCase();
  if (email !== '') return `email:${email}`;
  return null;
}

/** Flattened login result: the session secrets plus the identity the
 *  result carries. userToken + encryptionKey (+ refreshToken) are
 *  SESSION secrets — in-memory only, never persisted. */
export interface CircleLoginSession {
  userToken: string;
  encryptionKey: string;
  refreshToken?: string;
  provider?: string;
  socialUserUUID?: string;
  email?: string;
  name?: string;
}

/** Parse an SDK LoginResult ({ userToken, encryptionKey, refreshToken,
 *  oauthInfo: { provider, socialUserUUID, socialUserInfo: { name,
 *  email, phone } } }). Returns null when the session secrets are
 *  missing — a login without them is not a session. */
export function parseCircleLoginResult(body: unknown): CircleLoginSession | null {
  if (!isRecord(body)) return null;
  const userToken = typeof body.userToken === 'string' ? body.userToken : null;
  const encryptionKey = typeof body.encryptionKey === 'string' ? body.encryptionKey : null;
  if (!userToken || !encryptionKey) return null;
  const oauth = isRecord(body.oauthInfo) ? body.oauthInfo : null;
  const info = oauth && isRecord(oauth.socialUserInfo) ? oauth.socialUserInfo : null;
  const out: CircleLoginSession = { userToken, encryptionKey };
  if (typeof body.refreshToken === 'string' && body.refreshToken !== '') out.refreshToken = body.refreshToken;
  if (oauth && typeof oauth.provider === 'string' && oauth.provider !== '') out.provider = oauth.provider;
  if (oauth && typeof oauth.socialUserUUID === 'string' && oauth.socialUserUUID !== '') {
    out.socialUserUUID = oauth.socialUserUUID;
  }
  if (info && typeof info.email === 'string' && info.email !== '') out.email = info.email;
  if (info && typeof info.name === 'string' && info.name !== '') out.name = info.name;
  return out;
}

/** Wrap the callback-style sdk.performLogin in a promise. Resolves
 *  with the parsed login result; rejects with the SDK error (whose
 *  `code` may be 155720 / 155721 — see isCircleLoginMethodError). */
export function performSocialLogin(
  sdk: CircleSdk,
  provider: CircleSocialProvider,
  deviceToken: string,
  deviceEncryptionKey: string,
): Promise<CircleLoginSession> {
  return new Promise((resolve, reject) => {
    try {
      sdk.performLogin(
        provider,
        deviceToken,
        deviceEncryptionKey,
        (result) => {
          const parsed = parseCircleLoginResult(result);
          if (!parsed) reject(new Error('Sign-in did not return a session. Try again.'));
          else resolve(parsed);
        },
        (err) => {
          // Preserve the Circle error code on the Error: the caller
          // hides the method on 155720 / 155721, and a plain
          // `new Error(message)` would drop the code.
          const e = err instanceof Error ? err : new Error(err.message || 'Sign-in did not work. Try again.');
          const code = (err as { code?: unknown }).code;
          if (code !== undefined && !('code' in (e as unknown as Record<string, unknown>))) {
            (e as unknown as Record<string, unknown>).code = code;
          }
          reject(e);
        },
      );
    } catch (e) {
      reject(e instanceof Error ? e : new Error('Sign-in did not work. Try again.'));
    }
  });
}

/** Wrap the callback-style sdk.verifyOTP in a promise. `otpCode` is
 *  the code the user typed from the email (explicit-code path — see
 *  the CircleSdk comment: the SDK does not prompt for it). */
export function verifyCircleOtp(
  sdk: CircleSdk,
  otpCode: string,
  deviceToken: string,
  deviceEncryptionKey: string,
): Promise<CircleLoginSession> {
  return new Promise((resolve, reject) => {
    try {
      sdk.verifyOTP(
        otpCode,
        deviceToken,
        deviceEncryptionKey,
        (result) => {
          const parsed = parseCircleLoginResult(result);
          if (!parsed) reject(new Error('That code did not sign you in. Try again.'));
          else resolve(parsed);
        },
        (err) => {
          // Preserve the Circle error code (see performSocialLogin).
          const e = err instanceof Error ? err : new Error(err.message || 'That code did not work. Try again.');
          const code = (err as { code?: unknown }).code;
          if (code !== undefined && !('code' in (e as unknown as Record<string, unknown>))) {
            (e as unknown as Record<string, unknown>).code = code;
          }
          reject(e);
        },
      );
    } catch (e) {
      reject(e instanceof Error ? e : new Error('That code did not work. Try again.'));
    }
  });
}

/** A device-token pair from the Worker. Never stored, never logged —
 *  used once to start the SDK login, then dropped. */
export interface CircleDeviceToken {
  deviceToken: string;
  deviceEncryptionKey: string;
}

/** Parse a POST /api/circle/device-token/* body. Accepts Circle's
 *  { data: { deviceToken, deviceEncryptionKey } } envelope and the
 *  flat shape. Returns null on wrong shape. */
export function parseCircleDeviceToken(body: unknown): CircleDeviceToken | null {
  if (!isRecord(body)) return null;
  const inner = isRecord(body.data) ? body.data : body;
  const deviceToken = typeof inner.deviceToken === 'string' ? inner.deviceToken : null;
  const deviceEncryptionKey =
    typeof inner.deviceEncryptionKey === 'string' ? inner.deviceEncryptionKey : null;
  if (!deviceToken || !deviceEncryptionKey) return null;
  return { deviceToken, deviceEncryptionKey };
}

/** POST /api/circle/device-token/social|email — mint the device-token
 *  pair for a social login or an email sign-in. The email call also
 *  triggers Circle sending the one-time code to the address. Throws
 *  CircleApiError when the backend is not live yet. */
export async function requestCircleDeviceToken(args: {
  kind: 'social' | 'email';
  deviceId: string;
  email?: string;
}): Promise<CircleDeviceToken> {
  if (!args.deviceId || args.deviceId.trim() === '') {
    throw new CircleApiError('Circle could not start. Try again.');
  }
  if (args.kind === 'email') {
    const email = (args.email ?? '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new CircleApiError('Enter a valid email address.');
    }
  }
  const body = await circleApi<unknown>(`/api/circle/device-token/${args.kind}`, {
    method: 'POST',
    body: JSON.stringify({
      idempotencyKey: newCircleIdempotencyKey(),
      deviceId: args.deviceId.trim(),
      ...(args.kind === 'email' ? { email: (args.email ?? '').trim().toLowerCase() } : {}),
    }),
  });
  const pair = parseCircleDeviceToken(body);
  if (!pair) throw new CircleApiError('Circle did not respond as expected. Try again.');
  return pair;
}

/** A refreshed login session (POST /api/circle/session/refresh).
 *  refreshToken is present only when Circle rotates it — the caller
 *  keeps the old one otherwise. */
export interface CircleRefreshedSession {
  userToken: string;
  encryptionKey: string;
  refreshToken?: string;
}

/** Parse a POST /api/circle/session/refresh body (flat shape — the
 *  Worker returns the refreshed session, not a Circle envelope).
 *  Returns null on wrong shape. */
export function parseCircleRefreshedSession(body: unknown): CircleRefreshedSession | null {
  if (!isRecord(body)) return null;
  const userToken = typeof body.userToken === 'string' ? body.userToken : null;
  const encryptionKey = typeof body.encryptionKey === 'string' ? body.encryptionKey : null;
  if (!userToken || !encryptionKey) return null;
  const out: CircleRefreshedSession = { userToken, encryptionKey };
  if (typeof body.refreshToken === 'string' && body.refreshToken !== '') out.refreshToken = body.refreshToken;
  return out;
}

/** POST /api/circle/session/refresh — re-issue a social / email login
 *  session before its 14-day userToken expires. The refreshToken is a
 *  secret sent only to this Worker over HTTPS; it is never stored or
 *  logged. Throws CircleApiError on failure — the caller then asks
 *  the user to sign in again. */
export async function refreshCircleLoginSession(args: {
  userToken: string;
  refreshToken: string;
  deviceId?: string;
}): Promise<CircleRefreshedSession> {
  if (!args.userToken || !args.refreshToken) {
    throw new CircleApiError('Your sign-in expired. Sign in again.');
  }
  const body = await circleApi<unknown>('/api/circle/session/refresh', {
    method: 'POST',
    body: JSON.stringify({
      userToken: args.userToken,
      refreshToken: args.refreshToken,
      ...(args.deviceId ? { deviceId: args.deviceId } : {}),
    }),
  });
  const refreshed = parseCircleRefreshedSession(body);
  if (!refreshed) throw new CircleApiError('Your sign-in expired. Sign in again.');
  return refreshed;
}

/** Parse the `authMethods` flags from a GET /api/circle/config body.
 *  Returns null when the flags are absent or malformed — the caller
 *  falls back to PIN-only (DEFAULT_CIRCLE_AUTH_METHODS), never to a
 *  guess. Unknown keys are ignored; a non-boolean value fails the
 *  whole parse. */
export function parseCircleAuthMethods(body: unknown): CircleAuthMethods | null {
  if (!isRecord(body)) return null;
  const keys: (keyof CircleAuthMethods)[] = ['pin', 'google', 'apple', 'facebook', 'emailOtp'];
  const out = {} as CircleAuthMethods;
  for (const key of keys) {
    const v = body[key];
    if (typeof v !== 'boolean') return null;
    out[key] = v;
  }
  return out;
}

/** The sign-in methods to offer, in render order: the configured
 *  ones minus any the provider hid after a 155720 / 155721 failure.
 *  PIN stays first — it is the default method. */
export function visibleCircleAuthMethods(
  methods: CircleAuthMethods,
  hidden: CircleAuthMethod[],
): CircleAuthMethod[] {
  const order: CircleAuthMethod[] = ['pin', 'google', 'apple', 'facebook', 'emailOtp'];
  const hiddenSet = new Set(hidden);
  return order.filter((m) => methods[m] && !hiddenSet.has(m));
}

/** The kv key for this device's Circle user id. The id itself is
 *  NOT a secret (it is the external user id Circle stores), but it
 *  is unguessable — a random UUID — which is what stops anyone else
 *  minting a session for this device's Circle user. */
export const CIRCLE_DEVICE_USER_ID_KEY = 'stelix.circle.userId.v1';

/** UUID v4, from WebCrypto when available. The Math.random fallback
 *  only runs where WebCrypto is absent; the id is an opaque device
 *  identifier, not a cryptographic secret. */
export function newCircleDeviceUserId(): string {
  const bytes = new Uint8Array(16);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * This device's stable Circle user id: loaded from kv, or generated
 * once (UUID v4) and persisted. Every Circle call for this device
 * uses it — user creation, session minting, challenges, wallet
 * listing — so the backend's userId -> circle_users mapping always
 * resolves to the same Circle user. Never throws: storage failure
 * still returns a fresh id for this launch (the backend then
 * creates a second Circle user for the device, which is harmless —
 * the wallet list is what matters, and it is keyed by the id).
 */
export async function getOrCreateCircleDeviceUserId(): Promise<string> {
  try {
    const stored = await kvGet(CIRCLE_DEVICE_USER_ID_KEY);
    if (stored && /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(stored.trim())) {
      return stored.trim();
    }
    // A stored non-UUID id (from an older build) is replaced: Circle
    // expects the userId to be a UUID, and an unguessable id is what
    // protects the session endpoint.
    const fresh = newCircleDeviceUserId();
    try {
      await kvSet(CIRCLE_DEVICE_USER_ID_KEY, fresh);
    } catch {
      // Best-effort: the id still works for this launch.
    }
    return fresh;
  } catch {
    return newCircleDeviceUserId();
  }
}

/** POST /api/circle/challenges — ask the backend to create a Circle
 *  challenge of the given type. The backend calls Circle's server API
 *  with the API key (never the app). Returns the challengeId the SDK
 *  must execute. The mobile UPPER_SNAKE `type` is translated to the
 *  Worker's camelCase name here, so builders never need to know it. */
export async function createCircleChallenge(
  input: Record<string, unknown>,
): Promise<CircleChallenge> {
  const translated = { ...input };
  if (typeof translated.type === 'string') {
    const mapped = WORKER_CHALLENGE_TYPE[translated.type as CircleChallengeType];
    if (mapped) translated.type = mapped;
  }
  const body = await circleApi<unknown>('/api/circle/challenges', {
    method: 'POST',
    body: JSON.stringify(translated),
  });
  const challenge = parseCircleChallenge(body);
  if (!challenge) throw new CircleApiError('Circle did not respond as expected. Try again.');
  return challenge;
}

/** GET /api/circle/wallets — the user's Circle wallets (empty list
 *  when none exist yet — never a fake wallet). Two paths:
 *  - PIN: `userId` — the mapped device user id (existing path).
 *  - Social / email: `opts.userToken` — the login session's userToken,
 *    sent in the X-Circle-User-Token header (never in the query
 *    string). No userId is needed: the token identifies the user. */
export async function listCircleWallets(userId?: string, opts?: { userToken?: string }): Promise<CircleWallet[]> {
  if (opts?.userToken) {
    const body = await circleApi<unknown>('/api/circle/wallets', {
      headers: { 'X-Circle-User-Token': opts.userToken },
    });
    return parseCircleWallets(body);
  }
  const qs = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  const body = await circleApi<unknown>(`/api/circle/wallets${qs}`);
  return parseCircleWallets(body);
}

/** GET /api/circle/transactions/:id — poll one Circle transaction
 *  (status + txHash when mined). Returns the raw parsed body. */
export async function getCircleTransaction(id: string): Promise<Record<string, unknown> | null> {
  const body = await circleApi<unknown>(`/api/circle/transactions/${encodeURIComponent(id)}`);
  return isRecord(body) ? body : null;
}

/** GET /api/circle/config — does the backend have Circle set up?
 *  Returns null on ANY failure (backend down / endpoint not built):
 *  the caller treats that as "not configured", never as ready. */
export async function getCircleConfig(): Promise<CircleConfigResponse | null> {
  try {
    const body = await circleApi<unknown>('/api/circle/config');
    if (!isRecord(body)) return null;
    return {
      configured: body.configured === true,
      appIdConfigured: typeof body.appIdConfigured === 'boolean' ? body.appIdConfigured : undefined,
      blockchains: Array.isArray(body.blockchains)
        ? (body.blockchains as unknown[]).filter((b): b is string => typeof b === 'string')
        : undefined,
      authMethods: parseCircleAuthMethods(body.authMethods) ?? undefined,
      credentials: parseCircleSignInCredentials(body.credentials) ?? undefined,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Wallet-creation confirmation — the createWallet challenge MUST NOT
// be trusted to the SDK callback alone.
//
// ROOT CAUSE (2026-11-30, browser proof task 4e6f8fe3, web): tapping
// "Create Arc Wallet" opened Circle's PIN prompt, the PIN was
// accepted, the prompt closed — and the button spun forever (~3 min
// x2, no error, no timeout). The wallets WERE created at Circle
// both times (D1 circle_challenges: createWallet 17:30:07Z ->
// wallet 17:30:52Z; createWallet 17:34:05Z -> wallet 17:34:46Z;
// GET /api/circle/wallets lists three LIVE SCA wallets for that
// test user). The app never learned: the Web SDK
// (@circle-fin/w3s-pw-web-sdk 1.1.11) only invokes the execute()
// callback on an `onComplete` / `onError` postMessage — its `onClose`
// branch closes the modal and unsubscribes WITHOUT invoking the
// callback, and its 10s network-error timeout is disarmed after the
// first execute (`receivedResponseFromService` is set on the first
// onFrameReady and never reset). So when Circle's service closes the
// prompt without a result, the execute promise never settles and
// `executeChallengeWithSdk` has no timeout of its own.
//
// Fix: confirm creation against the authoritative source — the
// wallet list — instead of the callback alone. Poll while the
// execute is pending; a newly-appeared wallet resolves immediately,
// an execute failure still surfaces its real error (after one final
// list, in case the wallet was created anyway), and an overall cap
// throws a plain message instead of spinning forever.
// ---------------------------------------------------------------------------

/** How often the wallet list is re-read while a createWallet
 *  challenge is pending (Circle took ~45s to deploy the SCA wallet
 *  in the 2026-11-30 proof). */
export const AWAIT_WALLET_CREATION_POLL_MS = 10_000;
/** Overall cap on waiting for a created wallet to appear. The
 *  execute promise itself is user-paced (the PIN prompt stays open
 *  while the user types), so this only bounds the silent case. */
export const AWAIT_WALLET_CREATION_TIMEOUT_MS = 300_000;

/** True when an execute error means Circle reported the challenge
 *  as IN_PROGRESS — still being processed, not failed. The Web SDK
 *  reports this when the challenge UI closes before Circle's backend
 *  flips the challenge to COMPLETE: in the 2026-11-30 browser proof
 *  the PIN was set (security questions + "I agree" done, the later
 *  Create flow accepted the PIN) yet the result came back
 *  IN_PROGRESS. Pure, unit-tested. */
export function isCircleChallengeInProgressError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('IN_PROGRESS');
}

/** Cap on waiting for the initialize challenge's first wallet to
 *  appear after PIN setup. Circle creates it ~45s after the
 *  initialize challenge starts (2026-11-30 proof) — long enough to
 *  usually catch it, short enough that the user is not left
 *  spinning; a miss is best-effort, never a PIN failure. */
export const AWAIT_NEW_WALLET_TIMEOUT_MS = 120_000;

export interface AwaitNewWalletArgs {
  /** Re-list the user's wallets from the Worker (each call is
   *  bounded by circleApi's own 15s timeout, so a poll can never
   *  hang the loop). */
  listWallets: () => Promise<CircleWallet[]>;
  /** Wallet ids that already existed before the challenge — the
   *  new one must not be among them. */
  beforeIds: ReadonlySet<string>;
  /** How often to re-list while pending. Defaults to
   *  AWAIT_WALLET_CREATION_POLL_MS. */
  pollMs?: number;
  /** Overall cap. Defaults to AWAIT_NEW_WALLET_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Injectable clock for tests. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Poll the wallet list until a wallet that was not there before
 * appears, or the cap is hit (returns null — the caller decides
 * whether that is a failure). Same pattern as awaitWalletCreation
 * but with no execute promise: for PIN setup, the execute can
 * resolve COMPLETE while the wallet still lags ~45s behind, so
 * "execute resolved" must not end the wait. Never throws on a
 * failed poll — a failed poll is not a verdict.
 */
export async function awaitNewWallet(args: AwaitNewWalletArgs): Promise<CircleWallet | null> {
  const pollMs = args.pollMs ?? AWAIT_WALLET_CREATION_POLL_MS;
  const timeoutMs = args.timeoutMs ?? AWAIT_NEW_WALLET_TIMEOUT_MS;
  const sleep = args.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const startedAt = Date.now();
  for (;;) {
    let list: CircleWallet[] = [];
    try {
      list = await args.listWallets();
    } catch {
      // A failed poll is not a verdict — keep waiting until the cap.
      list = [];
    }
    const created = list.find((w) => !args.beforeIds.has(w.id));
    if (created) return created;
    if (Date.now() - startedAt >= timeoutMs) return null;
    await sleep(pollMs);
  }
}

export interface AwaitWalletCreationArgs {
  /** The execute promise for the createWallet challenge. It settles
   *  when the SDK reports back — or never, on web, when Circle's
   *  service closes the prompt without a result. */
  execute: Promise<string>;
  /** Re-list the user's wallets from the Worker (each call is
   *  bounded by circleApi's own 15s timeout, so a poll can never
   *  hang the loop). */
  listWallets: () => Promise<CircleWallet[]>;
  /** Wallet ids that already existed before the challenge — the
   *  created one must not be among them. */
  beforeIds: ReadonlySet<string>;
  /** How often to re-list while pending. Defaults to
   *  AWAIT_WALLET_CREATION_POLL_MS. */
  pollMs?: number;
  /** Overall cap. Defaults to AWAIT_WALLET_CREATION_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Injectable clock for tests. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Wait for a createWallet challenge to produce a wallet. Returns
 * the newly-appeared wallet as soon as the list shows it (without
 * waiting for the execute callback), or null when the execute
 * resolved first (the caller then lists once more, as before).
 * Throws the execute error when the execute failed and no wallet
 * appeared, and a plain "could not be confirmed" error when the cap
 * is hit with no wallet — never spins forever.
 */
export async function awaitWalletCreation(args: AwaitWalletCreationArgs): Promise<CircleWallet | null> {
  const pollMs = args.pollMs ?? AWAIT_WALLET_CREATION_POLL_MS;
  const timeoutMs = args.timeoutMs ?? AWAIT_WALLET_CREATION_TIMEOUT_MS;
  const sleep = args.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let executeError: unknown = null;
  let executeResolved = false;
  let executeSettled = false;
  // Attach both handlers up front: a rejection here is always
  // observed (never an unhandled rejection), even when the wallet
  // appears first and the caller never awaits the execute.
  args.execute.then(
    () => {
      executeResolved = true;
      executeSettled = true;
    },
    (e) => {
      // IN_PROGRESS is not a verdict (see
      // isCircleChallengeInProgressError): the challenge UI closed
      // before Circle's backend flipped the challenge to COMPLETE,
      // so the wallet may still appear. Keep polling until it does
      // or the cap is hit — the cap still bounds the wait.
      if (isCircleChallengeInProgressError(e)) return;
      executeError = e;
      executeSettled = true;
    },
  );
  const startedAt = Date.now();
  // Polling loop by design: each iteration is one bounded list call.
  for (;;) {
    let list: CircleWallet[] = [];
    try {
      list = await args.listWallets();
    } catch {
      // A failed poll is not a verdict — keep waiting until the cap.
      list = [];
    }
    const created = list.find((w) => !args.beforeIds.has(w.id));
    if (created) return created;
    if (executeSettled) {
      if (executeResolved) return null;
      throw executeError instanceof Error
        ? executeError
        : new Error('Could not create the wallet. Try again.');
    }
    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error(
        'The wallet could not be confirmed. It may have been created — check your wallets and try again if it is not there.',
      );
    }
    await sleep(pollMs);
  }
}

// ---------------------------------------------------------------------------
// Challenge request builders — the intent the Worker turns into a
// Circle server-API challenge. Pure functions, unit-tested.
// ---------------------------------------------------------------------------

/** Arc Mainnet — the only Circle blockchain Stelix offers. A testnet
 *  Circle wallet appears only if the backend serves it; the app never
 *  hardcodes one. New wallets are SCA (CIRCLE_NEW_WALLET_ACCOUNT_TYPE);
 *  'EOA' is only ever sent explicitly for the legacy type. */
export const CIRCLE_ARC_MAINNET = 'ARC';
export const CIRCLE_SUPPORTED_BLOCKCHAINS = [CIRCLE_ARC_MAINNET] as const;

// ---------------------------------------------------------------------------
// Circle Gateway (unified USDC balance) — WIRED (2026-11-29, Item 1).
// The Gateway flow lives in src/lib/gateway.ts: deposit (approve +
// deposit via Circle challenges), unified-balance reads (POST
// /v1/balances), and cross-chain sends (estimate -> sign burn intent
// via a SIGN_TYPED_DATA challenge -> POST /v1/transfer with the
// Forwarding Service -> poll status). The addresses below are the
// same verified constants gateway.ts uses; they are kept here too
// because the balance screen and older docs reference them.
//  - A unified balance only exists AFTER the user explicitly deposits
//    USDC into the GatewayWallet contract; it is not the wallet's
//    on-chain balance and must never be shown as if it were.
//  - Spending uses availableBalance only, never totalBalance.
//  - A plain ERC-20 transfer to the GatewayWallet is NOT credited
//    (funds lost) — deposits go through approve + deposit only.
// Addresses verified against Arc's official contract reference
// (docs.arc.io/arc/references/contract-addresses) and Circle's
// Gateway docs, cross-checked live (GET /v1/info) on 2026-11-29.
// ---------------------------------------------------------------------------
/** GatewayWallet on Arc Mainnet (domain 26). */
export const CIRCLE_GATEWAY_WALLET_ARC_MAINNET = '0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE';
/** GatewayMinter on Arc Mainnet (domain 26). */
export const CIRCLE_GATEWAY_MINTER_ARC_MAINNET = '0x2222222d7164433c4C09B0b0D809a9b52C04C205';
/** Native USDC on Arc (ERC-20 interface, 6 decimals) — already the
 *  live balance source for the Circle wallet via the Arc RPC. */
export const CIRCLE_USDC_ARC_MAINNET = '0x3600000000000000000000000000000000000000';

/** POST /api/circle/challenges body for a SET_PIN challenge (first
 *  run: the user sets the Circle PIN in the SDK UI). The initialize
 *  challenge ALSO creates the user's first wallet at Circle, so it
 *  carries the same accountType as wallet creation — SCA for new
 *  wallets. If this stayed EOA while creation asked for SCA, the
 *  user would end up with an EOA wallet first and an SCA wallet
 *  second. */
export function buildSetPinChallengeRequest(
  userId: string,
  accountType: CircleAccountType = CIRCLE_NEW_WALLET_ACCOUNT_TYPE,
  blockchain: string = CIRCLE_ARC_MAINNET,
): Record<string, unknown> {
  // The initialize challenge needs the blockchain too: the Worker
  // rejects a challenge with no blockchain, so every PIN setup failed
  // with "blockchain must be ARC-TESTNET or ARC" until this was added
  // (2026-11-29) — the wallet could never be created because the PIN
  // could never be set.
  return { type: 'SET_PIN', userId, accountType, blockchain };
}

/** POST /api/circle/challenges body for a CREATE_WALLET challenge.
 *  SCA on Arc Mainnet for new wallets (EOA only when explicitly
 *  passed — the legacy type). */
export function buildCreateWalletChallengeRequest(
  userId: string,
  blockchain: string = CIRCLE_ARC_MAINNET,
  accountType: CircleAccountType = CIRCLE_NEW_WALLET_ACCOUNT_TYPE,
): Record<string, unknown> {
  return { type: 'CREATE_WALLET', userId, blockchain, accountType };
}

/**
 * POST /api/circle/challenges body for a USDC transfer on Arc.
 * `amount` is in USDC token units (Arc USDC = 6 decimals; the backend
 * converts to base units). The backend creates the Circle TRANSFER
 * challenge; the user approves it in the Circle PIN UI, and the SDK
 * execute() returns the txHash.
 */
export function buildTransferChallengeRequest(args: {
  userId: string;
  walletId: string;
  to: string;
  amount: number;
  tokenSymbol?: string;
  blockchain?: string;
}): Record<string, unknown> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(args.to.trim())) {
    throw new Error('That does not look like a valid recipient address.');
  }
  if (!(args.amount > 0)) throw new Error('Enter an amount greater than 0.');
  return {
    type: 'TRANSFER',
    userId: args.userId,
    walletId: args.walletId,
    blockchain: args.blockchain ?? CIRCLE_ARC_MAINNET,
    tokenSymbol: args.tokenSymbol ?? 'USDC',
    destinationAddress: args.to.trim(),
    amount: String(args.amount),
  };
}

/**
 * POST /api/circle/challenges body for signing EIP-712 typed data
 * (e.g. a Gateway burn intent). `typedData` is the stringified
 * EIP-712 JSON { types, domain, primaryType, message } — built by
 * lib/gateway.ts. The backend creates the Circle SIGN_TYPED_DATA
 * challenge (POST /v1/w3s/user/sign/typedData); the user approves it
 * in the Circle PIN UI, and the SDK execute() result carries the
 * signature ONLY to the device (result.data.signature) — the app
 * must capture it there (see executeSigningChallengeWithSdk in the
 * provider) and POST it to the Gateway API itself. Nothing is
 * signed without the user's PIN approval.
 *
 * SCA note: a smart-contract (SCA) wallet cannot sign typed data
 * before its first on-chain transaction — the Gateway deposit itself
 * is an on-chain transaction, so deposit-first ordering covers this.
 * The app enforces it, not just assumes it: sendUnifiedBalance
 * refuses (with an honest "add to your balance first" message) until
 * the wallet holds an available unified balance, which only a
 * deposit can create — see assertCanSignGatewayBurnIntent in
 * lib/gateway.ts, unit-tested in __tests__/gateway.test.ts. */
export function buildSignTypedDataChallengeRequest(args: {
  userId: string;
  walletId: string;
  typedData: string;
  memo?: string;
  blockchain?: string;
}): Record<string, unknown> {
  if (!args.walletId.trim()) throw new Error('A Circle wallet is required to sign.');
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(args.typedData);
  } catch {
    parsed = null;
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typeof (parsed as { primaryType?: unknown }).primaryType !== 'string' ||
    typeof (parsed as { domain?: unknown }).domain !== 'object' ||
    typeof (parsed as { message?: unknown }).message !== 'object'
  ) {
    throw new Error('Typed data must be EIP-712 JSON with domain, primaryType and message.');
  }
  return {
    type: 'SIGN_TYPED_DATA',
    userId: args.userId,
    walletId: args.walletId,
    blockchain: args.blockchain ?? CIRCLE_ARC_MAINNET,
    typedData: args.typedData,
    ...(args.memo ? { memo: args.memo } : {}),
  };
}
/**
 * POST /api/circle/challenges body for a contract execution (e.g. a
 * StelixVault call, or a Gateway approve / deposit). `abiFunctionSignature`
 * + `abiParameters` are what Circle's contract-execution challenge
 * expects; `callData` is the pre-encoded calldata (built by
 * lib/circleVault.ts / lib/gateway.ts with ethers) so the backend can
 * verify / pass it through. The user approves the call in the Circle
 * PIN UI — Circle UCW cannot execute without that approval, so this
 * can never auto-sell on its own.
 */
export function buildContractExecutionChallengeRequest(args: {
  userId: string;
  walletId: string;
  contractAddress: string;
  abiFunctionSignature: string;
  abiParameters: unknown[];
  callData: string;
  blockchain?: string;
}): Record<string, unknown> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(args.contractAddress.trim())) {
    throw new Error('That does not look like a valid contract address.');
  }
  if (!args.abiFunctionSignature.trim()) throw new Error('A contract function signature is required.');
  if (!/^0x[0-9a-fA-F]*$/.test(args.callData.trim())) {
    throw new Error('Contract calldata must be a 0x hex string.');
  }
  return {
    type: 'CONTRACT_EXECUTION',
    userId: args.userId,
    walletId: args.walletId,
    blockchain: args.blockchain ?? CIRCLE_ARC_MAINNET,
    contractAddress: args.contractAddress.trim(),
    abiFunctionSignature: args.abiFunctionSignature.trim(),
    abiParameters: args.abiParameters,
    callData: args.callData.trim(),
  };
}
