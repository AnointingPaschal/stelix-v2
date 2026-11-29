/**
 * PUSH NOTIFICATIONS — Expo push token registration + local delivery.
 *
 * How it works now (Expo Go testing path): the app gets an Expo push
 * token for this project and registers it with POST /api/push/register
 * on the admin, so the admin can send alerts through the Expo push
 * service. Local activity alerts (lib/activityAlerts.ts) are shown on
 * the phone with scheduleNotificationAsync — those need no server.
 *
 * PRODUCTION PUSH CREDENTIALS — needed later, NOT set up here, and
 * production remote push does NOT work without them:
 * - iOS: an APNs key (.p8) + its Key ID + Team ID, uploaded with
 *   `eas credentials` for the production build. Without it Apple
 *   rejects every push to iOS.
 * - Android: FCM credentials — a google-services.json in the project
 *   (or the FCM service-account key uploaded with `eas credentials`).
 *   Without it Firebase rejects every push to Android.
 * - The Expo project id below is already in app.json
 *   (extra.eas.projectId); the token is bound to it.
 * Until those credentials exist, verify on a physical device through
 * Expo Go + the Expo push service (the token you get here works with
 * the Expo push tool), and rely on local alerts for activity.
 *
 * Privacy: the full push token is stored locally (kv) and sent only to
 * the admin's /api/push/register endpoint. It is NEVER logged and
 * NEVER shown in the UI — only its presence/absence is reported.
 *
 * Jest safety: expo-notifications is never statically imported here
 * (it is a native module). It is loaded with a dynamic import at call
 * time, and every public function accepts an injectable `PushDeps`
 * override so tests never touch the real module.
 */
import { kvGet, kvSet } from './storage';
import { getAdminApiBase } from './adminChains';
import { getRunningVersion } from './appUpdate';
import type { ActivityAlert, AlertRoute } from './activityAlerts';

export type PushPlatform = 'ios' | 'android' | 'web';
export type PushPermissionState = 'granted' | 'denied' | 'undetermined';

/** EAS project id, mirroring app.json (extra.eas.projectId). Fallback
 *  only — the running app's value is read from expo-constants first. */
export const EAS_PROJECT_ID = '084a22d2-abc4-4315-b8a9-cbc7a38a640a';

export const PUSH_TOKEN_KEY = 'stelix_push_token_v1';
export const PUSH_LAST_REGISTERED_KEY = 'stelix_push_last_registered_v1';
export const PUSH_PERMISSION_ASKED_KEY = 'stelix_push_permission_asked_v1';

const REGISTER_TIMEOUT_MS = 8000;

/** The exact payload the admin's POST /api/push/register expects. */
export interface PushRegisterPayload {
  expoPushToken: string;
  platform: 'ios' | 'android';
  walletAddress: string;
  appVersion: string;
  enabled: boolean;
}

export function buildPushRegisterPayload(input: {
  expoPushToken: string;
  platform: PushPlatform;
  walletAddress: string;
  appVersion: string;
  enabled: boolean;
}): PushRegisterPayload {
  return {
    expoPushToken: input.expoPushToken.trim(),
    platform: input.platform === 'android' ? 'android' : 'ios',
    walletAddress: input.walletAddress.trim().toLowerCase(),
    appVersion: input.appVersion.trim(),
    enabled: input.enabled,
  };
}

/** Minimal structural view of the expo-notifications functions used.
 *  Tests stub this; the real module is loaded dynamically. */
export interface NotificationsApi {
  setNotificationHandler(handler: {
    handleNotification: () => Promise<{
      shouldPlaySound: boolean;
      shouldSetBadge: boolean;
      shouldShowBanner: boolean;
      shouldShowList: boolean;
    }>;
  } | null): void;
  setNotificationChannelAsync(
    channelId: string,
    channel: { name: string; importance: number; vibrationPattern?: number[]; lightColor?: string },
  ): Promise<unknown>;
  getPermissionsAsync(): Promise<{ status: string }>;
  requestPermissionsAsync(): Promise<{ status: string }>;
  getExpoPushTokenAsync(options?: { projectId?: string }): Promise<{ data: string }>;
  scheduleNotificationAsync(request: {
    content: { title?: string; body?: string; data?: Record<string, string> };
    trigger: null;
  }): Promise<string>;
  addNotificationReceivedListener(listener: (notification: unknown) => void): { remove(): void };
  addNotificationResponseReceivedListener(
    listener: (response: {
      notification: { request: { content: { data?: Record<string, unknown> } } };
    }) => void,
  ): { remove(): void };
  AndroidImportance: { MAX: number; DEFAULT: number };
}

export interface PushDeps {
  notificationsApi?: NotificationsApi;
  fetchImpl?: typeof fetch;
  /** Override the project-id lookup (tests / non-Expo hosts). */
  projectIdReader?: () => Promise<string | null>;
  platform?: PushPlatform;
}

async function loadNotificationsApi(): Promise<NotificationsApi> {
  const mod = (await import('expo-notifications')) as unknown as NotificationsApi;
  return mod;
}

async function getNotificationsApi(deps?: PushDeps): Promise<NotificationsApi> {
  return deps?.notificationsApi ?? loadNotificationsApi();
}

/** Read the EAS project id from the running app config (dynamic import
 *  — expo-constants is a native module). Falls back to the constant
 *  above, which mirrors app.json. Never throws. */
export async function getPushProjectId(deps?: PushDeps): Promise<string> {
  if (deps?.projectIdReader) {
    try {
      return (await deps.projectIdReader()) ?? EAS_PROJECT_ID;
    } catch {
      return EAS_PROJECT_ID;
    }
  }
  try {
    const mod = (await import('expo-constants')) as unknown as {
      default?: { expoConfig?: { extra?: { eas?: { projectId?: unknown } } }; easConfig?: { projectId?: unknown } };
    };
    const fromExtra = mod.default?.expoConfig?.extra?.eas?.projectId;
    const fromEas = mod.default?.easConfig?.projectId;
    const id = typeof fromExtra === 'string' ? fromExtra : typeof fromEas === 'string' ? fromEas : null;
    return id && id.trim() !== '' ? id : EAS_PROJECT_ID;
  } catch {
    return EAS_PROJECT_ID;
  }
}

function mapPermissionStatus(status: string): PushPermissionState {
  if (status === 'granted') return 'granted';
  if (status === 'denied') return 'denied';
  return 'undetermined';
}

export async function getPushPermission(deps?: PushDeps): Promise<PushPermissionState> {
  try {
    const api = await getNotificationsApi(deps);
    const res = await api.getPermissionsAsync();
    return mapPermissionStatus(res.status);
  } catch {
    return 'undetermined';
  }
}

/**
 * Ask the system for notification permission. Only call this from a
 * moment the user understands — the Notifications screen or the
 * Settings toggle — never silently on launch. Returns the resulting
 * state; a denial leaves the app fully working, and the toggle then
 * explains how to re-enable in system settings.
 */
export async function requestPushPermission(deps?: PushDeps): Promise<PushPermissionState> {
  try {
    const api = await getNotificationsApi(deps);
    const current = await api.getPermissionsAsync();
    if (current.status === 'granted') return 'granted';
    const res = await api.requestPermissionsAsync();
    try {
      await kvSet(PUSH_PERMISSION_ASKED_KEY, '1');
    } catch {
      // ignore
    }
    return mapPermissionStatus(res.status);
  } catch {
    return 'undetermined';
  }
}

export async function hasAskedPushPermission(): Promise<boolean> {
  try {
    return (await kvGet(PUSH_PERMISSION_ASKED_KEY)) === '1';
  } catch {
    return false;
  }
}

export interface PromptPushPermissionOnceResult {
  /** True only when this call ran the one-time request path (the
   *  system permission was still undecided). */
  prompted: boolean;
  permission: PushPermissionState;
}

/**
 * Ask for notification permission at most ONCE ever — the first Home
 * visit after a wallet exists. Later visits never prompt again, and
 * neither does a visit after the user already decided in system
 * settings: the "asked" flag is written even when permission is
 * already granted or denied (no prompt is shown then), and even when
 * the request itself fails, so a flaky first attempt can never nag on
 * every visit. Never throws.
 */
export async function promptForPushPermissionOnce(
  deps?: PushDeps,
): Promise<PromptPushPermissionOnceResult> {
  try {
    if (await hasAskedPushPermission()) {
      return { prompted: false, permission: await getPushPermission(deps) };
    }
  } catch {
    // A storage read failure must not block the prompt — fall through
    // and ask; the flag write below still records the attempt.
  }
  let permission = await getPushPermission(deps);
  let prompted = false;
  if (permission === 'undetermined') {
    permission = await requestPushPermission(deps);
    prompted = true;
  }
  // Record the ask whatever happened — granted, denied, or failed —
  // so this runs at most once ever.
  try {
    await kvSet(PUSH_PERMISSION_ASKED_KEY, '1');
  } catch {
    // The flag write failing only matters if it keeps failing; the
    // system prompt itself is once-per-decision on iOS/Android (a
    // denied permission never re-prompts), so this stays safe.
  }
  return { prompted, permission };
}

/**
 * The Expo push token for this device+project, or null when permission
 * is not granted / push is unavailable (web, simulator without
 * credentials). Never throws, never logs the token.
 */
export async function getExpoPushToken(deps?: PushDeps): Promise<string | null> {
  if (deps?.platform === 'web') return null;
  try {
    const api = await getNotificationsApi(deps);
    const projectId = await getPushProjectId(deps);
    const token = await api.getExpoPushTokenAsync({ projectId });
    const value = typeof token?.data === 'string' ? token.data.trim() : '';
    if (value === '') return null;
    try {
      await kvSet(PUSH_TOKEN_KEY, value);
    } catch {
      // ignore — the token is still returned to the caller
    }
    return value;
  } catch {
    return null;
  }
}

export async function getStoredPushToken(): Promise<string | null> {
  try {
    return (await kvGet(PUSH_TOKEN_KEY)) ?? null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Registration with the admin.                                       */
/* ------------------------------------------------------------------ */

export interface PushRegisterResult {
  ok: boolean;
  status: number | null;
  reason?: string;
}

export async function registerPushToken(
  payload: PushRegisterPayload,
  deps?: PushDeps,
): Promise<PushRegisterResult> {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REGISTER_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${getAdminApiBase()}/api/push/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: null, reason: 'network' };
  } finally {
    clearTimeout(timer);
  }
}

interface LastRegistered {
  token: string;
  walletAddress: string;
  enabled: boolean;
}

async function loadLastRegistered(): Promise<LastRegistered | null> {
  try {
    const raw = await kvGet(PUSH_LAST_REGISTERED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const p = parsed as Partial<LastRegistered>;
    if (typeof p.token !== 'string' || typeof p.walletAddress !== 'string' || typeof p.enabled !== 'boolean') {
      return null;
    }
    return { token: p.token, walletAddress: p.walletAddress, enabled: p.enabled };
  } catch {
    return null;
  }
}

export interface EnsurePushRegistrationInput {
  walletAddress: string;
  platform: PushPlatform;
  enabled: boolean;
  /** Override the token lookup (tests). Defaults to getExpoPushToken. */
  getToken?: () => Promise<string | null>;
}

export type EnsurePushRegistrationResult =
  | { ok: true; reason: 'registered' | 'unchanged' | 'nothing-to-unregister' }
  | { ok: false; reason: 'no-wallet' | 'web' | 'no-token' | 'register-failed' };

/**
 * Register (or re-register) the device token with the admin:
 * - on launch and when the active wallet changes;
 * - when the token itself changes (a fresh token is stored and the
 *   comparison below catches it);
 * - when the user flips the notifications toggle (enabled:false is
 *   registered once, so the admin never sends to an opted-out device).
 * Skips the network call entirely when nothing changed. Never throws.
 */
export async function ensurePushRegistration(
  input: EnsurePushRegistrationInput,
  deps?: PushDeps,
): Promise<EnsurePushRegistrationResult> {
  const walletAddress = input.walletAddress.trim().toLowerCase();
  if (walletAddress === '') return { ok: false, reason: 'no-wallet' };
  if (input.platform === 'web') return { ok: false, reason: 'web' };
  const last = await loadLastRegistered();
  if (!input.enabled) {
    // Opted out: tell the server once (if it ever knew this device),
    // then never again until the user opts back in.
    if (!last || last.enabled === false) return { ok: true, reason: 'nothing-to-unregister' };
    const token = last.token;
    const payload = buildPushRegisterPayload({
      expoPushToken: token,
      platform: input.platform,
      walletAddress,
      appVersion: await getRunningVersion(),
      enabled: false,
    });
    const res = await registerPushToken(payload, deps);
    if (!res.ok) return { ok: false, reason: 'register-failed' };
    try {
      await kvSet(PUSH_LAST_REGISTERED_KEY, JSON.stringify({ token, walletAddress, enabled: false }));
    } catch {
      // ignore
    }
    return { ok: true, reason: 'registered' };
  }
  const token = input.getToken ? await input.getToken() : await getExpoPushToken(deps);
  if (!token) return { ok: false, reason: 'no-token' };
  if (last && last.token === token && last.walletAddress === walletAddress && last.enabled === true) {
    return { ok: true, reason: 'unchanged' };
  }
  const payload = buildPushRegisterPayload({
    expoPushToken: token,
    platform: input.platform,
    walletAddress,
    appVersion: await getRunningVersion(),
    enabled: true,
  });
  const res = await registerPushToken(payload, deps);
  if (!res.ok) return { ok: false, reason: 'register-failed' };
  try {
    await kvSet(PUSH_LAST_REGISTERED_KEY, JSON.stringify({ token, walletAddress, enabled: true }));
  } catch {
    // ignore
  }
  return { ok: true, reason: 'registered' };
}

/* ------------------------------------------------------------------ */
/* Settings toggle behaviour (pure — unit-tested).                    */
/* ------------------------------------------------------------------ */

export interface PushToggleDecision {
  /** Whether the toggle ends up on. */
  nextEnabled: boolean;
  /** True when turning on needs a system permission request first. */
  needsPermissionRequest: boolean;
  /** True when the system permission is denied — the toggle stays off
   *  and the UI must point at system settings instead. */
  needsSystemSettings: boolean;
}

/**
 * Turning alerts off is always allowed. Turning them on with a denied
 * system permission stays off (requesting again would do nothing —
 * iOS/Android only show the prompt once); with an undetermined
 * permission the prompt is shown.
 */
export function decidePushToggle(input: {
  turningOn: boolean;
  permission: PushPermissionState;
}): PushToggleDecision {
  if (!input.turningOn) {
    return { nextEnabled: false, needsPermissionRequest: false, needsSystemSettings: false };
  }
  if (input.permission === 'denied') {
    return { nextEnabled: false, needsPermissionRequest: false, needsSystemSettings: true };
  }
  if (input.permission === 'granted') {
    return { nextEnabled: true, needsPermissionRequest: false, needsSystemSettings: false };
  }
  return { nextEnabled: true, needsPermissionRequest: true, needsSystemSettings: false };
}

/* ------------------------------------------------------------------ */
/* Local delivery + tap routing.                                      */
/* ------------------------------------------------------------------ */

/**
 * Foreground handler: a notification that arrives while the app is
 * open still shows as a banner and in the list. Badge is deliberately
 * NOT set — there is no badge-count bookkeeping yet, and a badge that
 * never clears is worse than none.
 */
export async function setupPushNotificationHandler(deps?: PushDeps): Promise<void> {
  try {
    const api = await getNotificationsApi(deps);
    api.setNotificationHandler({
      handleNotification: async () => ({
        shouldPlaySound: true,
        shouldSetBadge: false,
        shouldShowBanner: true,
        shouldShowList: true,
      }),
    });
    if (deps?.platform === 'android') {
      try {
        await api.setNotificationChannelAsync('default', {
          name: 'Stelix alerts',
          importance: api.AndroidImportance.MAX,
          vibrationPattern: [0, 250, 250, 250],
          lightColor: '#FF231F7C',
        });
      } catch {
        // A missing channel falls back to the OS default — alerts still show.
      }
    }
  } catch {
    // Push is unavailable on this host (e.g. web) — the app works
    // without it; the in-app feed is the fallback.
  }
}

/** Notification `data` payload for an alert — strings only, so a tap
 *  can always be routed. Never includes a token or any secret. */
export function routeDataForAlert(route: AlertRoute): Record<string, string> {
  const data: Record<string, string> = { screen: route.screen };
  if (route.hash) data.hash = route.hash;
  if (route.symbol) data.symbol = route.symbol;
  if (route.lockId) data.lockId = route.lockId;
  return data;
}

/** Map a tapped notification's data to the screen it opens. */
export function routePathForNotification(data: unknown): string {
  if (!data || typeof data !== 'object') return '/(tabs)';
  const d = data as Record<string, unknown>;
  const screen = typeof d.screen === 'string' ? d.screen : '';
  if (screen === 'tx' && typeof d.hash === 'string' && d.hash !== '') return `/tx/${d.hash}`;
  if (screen === 'token' && typeof d.symbol === 'string' && d.symbol !== '') {
    return `/token/${encodeURIComponent(d.symbol)}`;
  }
  if (screen === 'lock' && typeof d.lockId === 'string' && d.lockId !== '') return `/vault/${d.lockId}`;
  if (screen === 'notifications') return '/notifications';
  return '/(tabs)';
}

/** Show an activity alert on the phone right now (local notification).
 *  No-op on hosts without the native module. Never throws. */
export async function showLocalAlert(alert: ActivityAlert, deps?: PushDeps): Promise<void> {
  try {
    const api = await getNotificationsApi(deps);
    await api.scheduleNotificationAsync({
      content: {
        title: alert.title,
        body: alert.body,
        data: routeDataForAlert(alert.route),
      },
      trigger: null,
    });
  } catch {
    // Local delivery is best-effort — the in-app feed still records it.
  }
}

/**
 * Listen for notifications while the app runs. A tap calls onTap with
 * the notification's data (route with routePathForNotification).
 * Returns an unsubscribe function. Never throws.
 */
export function startPushListeners(
  onTap: (data: Record<string, unknown>) => void,
  deps?: PushDeps,
): () => void {
  let received: { remove(): void } | null = null;
  let response: { remove(): void } | null = null;
  void getNotificationsApi(deps)
    .then((api) => {
      try {
        received = api.addNotificationReceivedListener(() => {
          // Foreground arrival: the handler already shows the banner;
          // nothing else to do here.
        });
        response = api.addNotificationResponseReceivedListener((res) => {
          const data = res.notification.request.content.data;
          if (data && typeof data === 'object') onTap(data as Record<string, unknown>);
        });
      } catch {
        // Listeners unavailable — taps simply do nothing extra.
      }
    })
    .catch(() => {
      // ignore
    });
  return () => {
    try {
      received?.remove();
    } catch {
      // ignore
    }
    try {
      response?.remove();
    } catch {
      // ignore
    }
  };
}
