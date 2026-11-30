/**
 * Circle Web SDK loader — web build only (Metro resolves this file
 * instead of `circleWebSdk.ts` on the web build).
 *
 * The Circle Web SDK (@circle-fin/w3s-pw-web-sdk 1.1.11) is the
 * browser counterpart of the React Native SDK: same challenge model
 * (the Worker creates the challenge server-side; the SDK executes it
 * in Circle's hosted UI, here an iframe at pw-auth.circle.com), same
 * session secrets (userToken + encryptionKey from POST
 * /api/circle/session), same App ID. It is a singleton
 * (`new W3SSdk()` returns the existing instance) and `getDeviceId()`
 * MUST be called after init — without it `execute()` silently fails
 * (Circle docs + the SDK's own source).
 *
 * Scope (2026-11-30): the PIN path only — init / execute /
 * getDeviceId. That is the path the browser task verifies (Set PIN
 * → Create Arc Wallet → wallet in the Wallets sheet).
 *
 * NOT wired on web yet, and the provider gates those methods off on
 * web so no button can fail on them:
 * - Social login: the Web SDK's `performLogin(provider)` takes no
 *   device token — it needs `loginConfigs` (Google client ID +
 *   redirect URI, Firebase config for Apple) passed via
 *   `updateConfigs`, and Google/Facebook redirect the browser away
 *   and back, so the provider would have to re-hydrate the login
 *   result after the reload (the SDK fires `onLoginComplete` on the
 *   reloaded page). The provider has none of that plumbing yet, and
 *   the Console/Firebase setup for those methods is not done either.
 * - Email OTP: the Web SDK's `verifyOtp()` takes no code — the code
 *   is typed in Circle's iframe UI, not the app's own code box, so
 *   the provider's collect-the-code-first flow needs a web branch.
 * - `performLogout` does not exist on the Web SDK; `setBiometricsPin`
 *   is native-only.
 * The wrapper below rejects those calls with a plain message; it
 * never pretends they work.
 */
import type {
  CircleExecuteResult,
  CircleLoginError,
  CircleLoginResult,
  CircleSdk,
  CircleSocialProvider,
} from './circle';

/** The Web SDK's challenge result shape (from its own .d.ts). */
export interface WebChallengeResult {
  type: string;
  status: string;
  data?: {
    signature?: string;
    txHash?: string;
    signedTransaction?: string;
  };
}

/** The Web SDK's error shape (from its own .d.ts). */
export interface WebSdkError {
  code?: string | number;
  message?: string;
}

/**
 * Map a Web SDK challenge result onto the RN-style execute result
 * the provider reads (`result.status`, `result.data.txHash` /
 * `signedTransaction` / `signature`). Pure, unit-tested.
 *
 * Note the declared web result type carries `data` only on the
 * sign-transaction / sign-message results — a transfer challenge
 * result is `{ type, status }` with no `data`, so on web a send
 * resolves with no txHash and the provider says so honestly ("could
 * not be confirmed — check History"). The mapping passes `data`
 * through when Circle's service does send it, so nothing is lost
 * when it is present.
 */
export function mapWebExecuteResult(result: WebChallengeResult): CircleExecuteResult {
  return {
    result: {
      status: result.status,
      data:
        result.data !== undefined
          ? {
              txHash: result.data.txHash,
              signedTransaction: result.data.signedTransaction,
              signature: result.data.signature,
            }
          : undefined,
    },
  };
}

/**
 * Map a Web SDK error onto the Error the provider surfaces. Pure,
 * unit-tested. The numeric code is kept as a `(<code>)` prefix —
 * the native SDK's errors arrive the same way ("(-1) …"), so the
 * Circle screen shows one consistent shape on both platforms.
 */
export function mapWebExecuteError(error: unknown): Error {
  const record = (error ?? {}) as WebSdkError;
  const message =
    typeof record.message === 'string' && record.message.trim() !== ''
      ? record.message.trim()
      : 'Could not complete the transaction. Nothing was sent.';
  if (record.code !== undefined && record.code !== null && String(record.code).trim() !== '') {
    return new Error(`(${record.code}) ${message}`);
  }
  return new Error(message);
}

/**
 * Remove Circle's challenge iframe ('sdkIframe') when it is still in
 * the page after the challenge's effect has been confirmed on our
 * side (a wallet appeared). The Web SDK removes the iframe itself
 * on its onComplete / onClose postMessages — but when Circle's
 * service posts neither, the full-screen iframe stays covering the
 * app and the page looks frozen even though the wallet is already
 * created. Call only after the effect is confirmed (wallet listed):
 * before that the user may still be typing their PIN in it.
 * Best-effort no-op when the iframe is already gone (or there is no
 * document — Jest / native). Pure DOM, no SDK internals beyond the
 * element id the SDK itself uses to find and remove it.
 */
export function dismissCircleChallengeUi(): void {
  if (typeof document === 'undefined') return;
  document.getElementById('sdkIframe')?.remove();
}

/** Minimal structural type for the Web SDK instance (the real type
 *  comes from the dynamic import — this file must never statically
 *  import the package, or Metro would pull it into the native
 *  bundle through this module). */
interface WebSdkInstance {
  setAuthentication: (auth: { userToken: string; encryptionKey: string }) => void;
  getDeviceId: () => Promise<string>;
  execute: (
    challengeId: string,
    onCompleted?: (error: WebSdkError | undefined, result: WebChallengeResult | undefined) => void,
  ) => void;
}

/**
 * The Web SDK behind the app's `CircleSdk` interface. Constructed
 * once per page load (the Web SDK is a singleton); `init` must run
 * before anything else — it creates the SDK instance and resolves
 * the device id, which `execute` silently requires.
 */
class WebCircleSdk implements CircleSdk {
  private web: WebSdkInstance | null = null;
  private cachedDeviceId = '';

  async init(config: { endpoint: string; appId: string }): Promise<void> {
    // `endpoint` is the RN SDK's Circle API base; the Web SDK talks
    // to Circle through its own iframe service (pw-auth.circle.com),
    // so it takes only the App ID. The parameter is accepted to keep
    // this class behind the shared CircleSdk interface.
    const { W3SSdk } = await import('@circle-fin/w3s-pw-web-sdk');
    const instance = new W3SSdk({ appSettings: { appId: config.appId } }) as unknown as WebSdkInstance;
    this.web = instance;
    // Required: without a getDeviceId() call first, execute() fails
    // silently. The id is cached so the sync getDeviceId()/deviceId
    // accessors below can serve it.
    this.cachedDeviceId = await instance.getDeviceId();
  }

  execute(
    userToken: string,
    encryptionKey: string,
    challengeIds: string[],
    onSuccess: (result: CircleExecuteResult) => void,
    onError: (err: { message?: string }) => void,
  ): void {
    const web = this.web;
    if (!web) {
      onError({ message: 'Circle could not start. Try again.' });
      return;
    }
    const challengeId = challengeIds[0];
    if (!challengeId) {
      onError({ message: 'Circle could not start. Try again.' });
      return;
    }
    try {
      web.setAuthentication({ userToken, encryptionKey });
      web.execute(challengeId, (error, result) => {
        if (error || !result) {
          onError({ message: mapWebExecuteError(error).message });
          return;
        }
        onSuccess(mapWebExecuteResult(result));
      });
    } catch (e) {
      onError({ message: e instanceof Error ? e.message : 'Circle could not start. Try again.' });
    }
  }

  async setBiometricsPin(): Promise<unknown> {
    // Native-only: there is no biometrics PIN on the Web SDK.
    throw new Error('Biometrics are not available for this wallet on web.');
  }

  get deviceId(): string {
    return this.cachedDeviceId;
  }

  getDeviceId(): string {
    return this.cachedDeviceId;
  }

  performLogin(
    _provider: CircleSocialProvider,
    _deviceToken: string,
    _deviceEncryptionKey: string,
    _onSuccess: (result: CircleLoginResult) => void,
    onError: (err: CircleLoginError) => void,
  ): void {
    // Not wired on web yet (see the header): the Web SDK's
    // performLogin takes no device token and needs loginConfigs +
    // OAuth redirect rehydration the provider does not have. The
    // provider gates social methods off on web, so this is
    // unreachable from the UI — it rejects honestly rather than
    // pretending to sign in.
    onError({ message: 'Social sign-in is not available on web yet.' });
  }

  verifyOTP(
    _otpToken: string,
    _deviceToken: string,
    _deviceEncryptionKey: string,
    _onSuccess: (result: CircleLoginResult) => void,
    onError: (err: CircleLoginError) => void,
  ): void {
    // Not wired on web yet (see the header): the Web SDK's verifyOtp
    // takes no code — the code is typed in Circle's iframe UI, so the
    // provider's collect-the-code-first flow needs a web branch.
    // The provider gates email sign-in off on web.
    onError({ message: 'Email sign-in is not available on web yet.' });
  }

  performLogout(
    _provider: CircleSocialProvider,
    onComplete: () => void,
    _onError: (err: CircleLoginError) => void,
  ): void {
    // The Web SDK has no logout call; the web session is the
    // in-memory userToken, which the provider drops on sign-out.
    onComplete();
  }
}

let webSdkPromise: Promise<CircleSdk | null> | null = null;

/**
 * Load the Circle Web SDK and wrap it behind the app's `CircleSdk`
 * interface. Returns null (never throws) when the package cannot
 * load — the caller reports 'sdk-missing' honestly.
 */
export async function loadWebCircleSdk(): Promise<CircleSdk | null> {
  if (webSdkPromise) return webSdkPromise;
  webSdkPromise = (async (): Promise<CircleSdk | null> => {
    try {
      const sdk = new WebCircleSdk();
      return sdk;
    } catch {
      return null;
    }
  })();
  return webSdkPromise;
}
