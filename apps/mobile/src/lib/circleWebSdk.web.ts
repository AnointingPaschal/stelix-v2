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

/**
 * Local structural mirror of the Web SDK's `ThemeColor` (from
 * @circle-fin/w3s-pw-web-sdk 1.1.11 `dist/src/types.d.ts`, all 52
 * fields). Declared here instead of imported: this file must never
 * statically import the package, or Metro would pull it into the
 * native bundle.
 */
export interface CircleThemeColor {
  backdrop?: string;
  backdropOpacity?: number;
  divider?: string;
  bg?: string;
  success?: string;
  error?: string;
  textMain?: string;
  textMain2?: string;
  textAuxiliary?: string;
  textAuxiliary2?: string;
  textSummary?: string;
  textSummaryHighlight?: string;
  textPlaceholder?: string;
  textDetailToggle?: string;
  textInteractive?: string;
  interactiveBg?: string;
  tooltipText?: string;
  tooltipBg?: string;
  pinDotBase?: string;
  pinDotBaseBorder?: string;
  pinDotActivated?: string;
  enteredPinText?: string;
  inputText?: string;
  inputBorderFocused?: string;
  inputBorderFocusedError?: string;
  inputBg?: string;
  inputBgDisabled?: string;
  dropdownBg?: string;
  dropdownBorderIsOpen?: string;
  dropdownBorderError?: string;
  mainBtnText?: string;
  mainBtnTextDisabled?: string;
  mainBtnTextOnHover?: string;
  mainBtnBg?: string;
  mainBtnBgOnHover?: string;
  mainBtnBgDisabled?: string;
  secondBtnText?: string;
  secondBtnTextDisabled?: string;
  secondBtnTextOnHover?: string;
  secondBtnBorder?: string;
  secondBtnBorderOnHover?: string;
  secondBtnBgOnHover?: string;
  secondBtnBorderDisabled?: string;
  plainBtnText?: string;
  plainBtnTextDisabled?: string;
  plainBtnTextOnHover?: string;
  plainBtnBg?: string;
  plainBtnBgOnHover?: string;
  recoverPinHintTitle?: string;
  recoverPinHintTitleBg?: string;
  recoverPinHint?: string;
  titleGradients?: string[];
}

/**
 * Local structural mirror of the Web SDK's `Resources` — only the
 * fields Stelix sets. Same no-static-import rule as above.
 */
export interface CircleResources {
  securityIntroMain?: string;
  securityConfirmMain?: string;
}

/**
 * Stelix colours for Circle's hosted screens, applied with the Web
 * SDK's `setThemeColor` (see `applyStelixCircleStyling`). Palette:
 * white #FFFFFF, navy #0B1220, mint #10B981, mintDark #059669,
 * mintSoft #D1FAE5, grey #64748B, borders #E5E7EB. Errors stay a
 * plain red (#DC2626) — never mint. Mint #10B981 is used for fills
 * and focus rings; mintDark #059669 for text accents (mint is too
 * light to read as text on white). The primary button is navy, like
 * the app's own primary buttons.
 *
 * This is COLOURS ONLY. Circle's hosted screens keep their own
 * layout, keypad and backspace behaviour — the SDK exposes no API
 * for those, and the PIN must stay inside Circle's screen (the app
 * never sees it).
 */
export const STELIX_CIRCLE_THEME_COLOR: CircleThemeColor = {
  backdrop: '#0B1220',
  backdropOpacity: 0.5,
  divider: '#E5E7EB',
  bg: '#FFFFFF',
  success: '#059669',
  error: '#DC2626',
  textMain: '#0B1220',
  textMain2: '#64748B',
  textAuxiliary: '#64748B',
  textAuxiliary2: '#64748B',
  textSummary: '#0B1220',
  textSummaryHighlight: '#059669',
  textPlaceholder: '#64748B',
  textDetailToggle: '#059669',
  textInteractive: '#059669',
  interactiveBg: '#D1FAE5',
  tooltipText: '#0B1220',
  tooltipBg: '#FFFFFF',
  pinDotBase: '#FFFFFF',
  pinDotBaseBorder: '#64748B',
  pinDotActivated: '#10B981',
  enteredPinText: '#0B1220',
  inputText: '#0B1220',
  inputBorderFocused: '#10B981',
  inputBorderFocusedError: '#DC2626',
  inputBg: '#FFFFFF',
  inputBgDisabled: '#E5E7EB',
  dropdownBg: '#FFFFFF',
  dropdownBorderIsOpen: '#10B981',
  dropdownBorderError: '#DC2626',
  mainBtnText: '#FFFFFF',
  mainBtnTextDisabled: '#FFFFFF',
  mainBtnTextOnHover: '#FFFFFF',
  mainBtnBg: '#0B1220',
  mainBtnBgOnHover: '#059669',
  mainBtnBgDisabled: '#E5E7EB',
  secondBtnText: '#0B1220',
  secondBtnTextDisabled: '#64748B',
  secondBtnTextOnHover: '#059669',
  secondBtnBorder: '#E5E7EB',
  secondBtnBorderOnHover: '#10B981',
  secondBtnBgOnHover: '#D1FAE5',
  secondBtnBorderDisabled: '#E5E7EB',
  plainBtnText: '#059669',
  plainBtnTextDisabled: '#64748B',
  plainBtnTextOnHover: '#10B981',
  plainBtnBg: '#FFFFFF',
  plainBtnBgOnHover: '#D1FAE5',
  recoverPinHintTitle: '#0B1220',
  recoverPinHintTitleBg: '#D1FAE5',
  recoverPinHint: '#64748B',
  // The gradient title ("PIN" on the PIN screen) was purple/blue;
  // now mint fading to mintDark.
  titleGradients: ['#10B981', '#059669'],
};

/**
 * The Stelix logo as a stable public URL: the app's own
 * `apps/mobile/assets/icon.png` (navy disc, white S — verified the
 * file in the repo), served from the public repo at a pinned commit
 * so the URL never moves. Verified live: HTTP 200, image/png,
 * 69,873 bytes (the local file's size). Used as the illustration on
 * Circle's security-intro and security-confirm screens.
 *
 * Deliberately NOT set: `fontFamily` — the SDK's font option needs
 * a webfont `{ name, url }`, and Stelix uses no custom font (the
 * app is system-font; Circle's default sans already matches it
 * closely). Setting a guessed font would be inventing one.
 */
export const STELIX_CIRCLE_LOGO_URL =
  'https://raw.githubusercontent.com/AnointingPaschal/stelix-v2/be5822f26941949b31b79620d47bd56bfe7f1afa/apps/mobile/assets/icon.png';

/** Resources for Circle's hosted screens: the Stelix logo on the
 *  security-intro and security-confirm screens. */
export const STELIX_CIRCLE_RESOURCES: CircleResources = {
  securityIntroMain: STELIX_CIRCLE_LOGO_URL,
  securityConfirmMain: STELIX_CIRCLE_LOGO_URL,
};

/**
 * Style Circle's hosted screens in Stelix colours. One call covers
 * the WHOLE flow (onboarding → PIN → security questions → confirm):
 * the SDK holds a single `themeColor` + `resources` on its
 * singleton instance and posts them as one `customizations` bundle
 * to its iframe when it loads (`onFrameReady` in the SDK's own
 * source) — every screen in the flow renders from that same bundle.
 * Call in `init()`, before any `execute()`, so the theme is set
 * before the iframe ever opens. Pure — takes any object with the
 * two setters, so it is unit-testable with a fake.
 */
export function applyStelixCircleStyling(sdk: {
  setThemeColor: (themeColor: CircleThemeColor) => void;
  setResources: (resources: CircleResources) => void;
}): void {
  sdk.setThemeColor(STELIX_CIRCLE_THEME_COLOR);
  sdk.setResources(STELIX_CIRCLE_RESOURCES);
}

/** Minimal structural type for the Web SDK instance (the real type
 *  comes from the dynamic import — this file must never statically
 *  import the package, or Metro would pull it into the native
 *  bundle through this module). */
interface WebSdkInstance {
  setAuthentication: (auth: { userToken: string; encryptionKey: string }) => void;
  setThemeColor: (themeColor: CircleThemeColor) => void;
  setResources: (resources: CircleResources) => void;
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
    // Style Circle's hosted screens (onboarding → PIN → security
    // questions → confirm) in Stelix colours before the iframe ever
    // opens: one call covers the whole flow (see
    // applyStelixCircleStyling).
    applyStelixCircleStyling(instance);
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
