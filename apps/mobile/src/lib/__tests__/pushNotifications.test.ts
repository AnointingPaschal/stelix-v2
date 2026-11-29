/**
 * Push notifications (src/lib/pushNotifications.ts) — token
 * registration payload + re-registration, permission toggle behaviour,
 * and tap routing. The real expo-notifications module is never loaded
 * here: every test injects a fake API and a fake fetch.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  EAS_PROJECT_ID,
  PUSH_LAST_REGISTERED_KEY,
  PUSH_PERMISSION_ASKED_KEY,
  PUSH_TOKEN_KEY,
  buildPushRegisterPayload,
  decidePushToggle,
  ensurePushRegistration,
  getPushPermission,
  getPushProjectId,
  hasAskedPushPermission,
  promptForPushPermissionOnce,
  registerPushToken,
  requestPushPermission,
  routeDataForAlert,
  routePathForNotification,
  showLocalAlert,
  type NotificationsApi,
  type PushDeps,
} from '../pushNotifications';
import { kvDelete } from '../storage';

const SRC = path.resolve(__dirname, '..', '..');

const TOKEN = 'ExponentPushToken[test-token-123]';
const WALLET = '0xCca907AE079DB7638A4d2D3e82defaea5FBDF383';

function makeApi(over: Partial<NotificationsApi> = {}): NotificationsApi & {
  scheduleNotificationAsync: jest.Mock;
  requestPermissionsAsync: jest.Mock;
  getPermissionsAsync: jest.Mock;
  getExpoPushTokenAsync: jest.Mock;
} {
  return {
    setNotificationHandler: jest.fn(),
    setNotificationChannelAsync: jest.fn(async () => {}),
    getPermissionsAsync: jest.fn(async () => ({ status: 'undetermined' })),
    requestPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
    getExpoPushTokenAsync: jest.fn(async () => ({ data: TOKEN })),
    scheduleNotificationAsync: jest.fn(async () => 'notif-id'),
    addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
    addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
    AndroidImportance: { MAX: 4, DEFAULT: 3 },
    ...over,
  } as unknown as NotificationsApi & {
    scheduleNotificationAsync: jest.Mock;
    requestPermissionsAsync: jest.Mock;
    getPermissionsAsync: jest.Mock;
    getExpoPushTokenAsync: jest.Mock;
  };
}

function makeFetch(status = 200, ok = true): jest.Mock {
  return jest.fn(async () => ({ ok, status, json: async () => ({}) }));
}

beforeEach(async () => {
  await kvDelete(PUSH_LAST_REGISTERED_KEY);
  await kvDelete(PUSH_TOKEN_KEY);
  await kvDelete(PUSH_PERMISSION_ASKED_KEY);
});

describe('buildPushRegisterPayload', () => {
  it('matches the admin contract: token, platform, wallet, version, enabled', () => {
    const payload = buildPushRegisterPayload({
      expoPushToken: `  ${TOKEN} `,
      platform: 'ios',
      walletAddress: WALLET,
      appVersion: '2.0.0',
      enabled: true,
    });
    expect(payload).toEqual({
      expoPushToken: TOKEN,
      platform: 'ios',
      walletAddress: WALLET.toLowerCase(),
      appVersion: '2.0.0',
      enabled: true,
    });
  });

  it('normalises android and any other platform to ios/android only', () => {
    expect(buildPushRegisterPayload({ expoPushToken: TOKEN, platform: 'android', walletAddress: WALLET, appVersion: '2.0.0', enabled: true }).platform).toBe('android');
    expect(buildPushRegisterPayload({ expoPushToken: TOKEN, platform: 'web', walletAddress: WALLET, appVersion: '2.0.0', enabled: true }).platform).toBe('ios');
  });
});

describe('registerPushToken', () => {
  it('POSTs the payload to /api/push/register', async () => {
    const fetchImpl = makeFetch();
    const payload = buildPushRegisterPayload({ expoPushToken: TOKEN, platform: 'ios', walletAddress: WALLET, appVersion: '2.0.0', enabled: true });
    const res = await registerPushToken(payload, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(res).toEqual({ ok: true, status: 200 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://stelix-admin.pages.dev/api/push/register');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(payload);
  });

  it('never throws — a failed request reports ok:false', async () => {
    const failing = jest.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    await expect(registerPushToken(
      buildPushRegisterPayload({ expoPushToken: TOKEN, platform: 'ios', walletAddress: WALLET, appVersion: '2.0.0', enabled: true }),
      { fetchImpl: failing },
    )).resolves.toEqual({ ok: false, status: null, reason: 'network' });

    const bad = makeFetch(500, false);
    await expect(registerPushToken(
      buildPushRegisterPayload({ expoPushToken: TOKEN, platform: 'ios', walletAddress: WALLET, appVersion: '2.0.0', enabled: true }),
      { fetchImpl: bad as unknown as typeof fetch },
    )).resolves.toEqual({ ok: false, status: 500 });
  });
});

describe('ensurePushRegistration — register once, re-register on change', () => {
  function deps(fetchImpl: jest.Mock, token = TOKEN): PushDeps {
    return {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      notificationsApi: makeApi({ getExpoPushTokenAsync: jest.fn(async () => ({ data: token })) }),
    };
  }

  it('registers on first launch and skips the call when nothing changed', async () => {
    const fetchImpl = makeFetch();
    const input = { walletAddress: WALLET, platform: 'ios' as const, enabled: true };
    expect(await ensurePushRegistration(input, deps(fetchImpl))).toEqual({ ok: true, reason: 'registered' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await ensurePushRegistration(input, deps(fetchImpl))).toEqual({ ok: true, reason: 'unchanged' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('re-registers when the token changes', async () => {
    const fetchImpl = makeFetch();
    const input = { walletAddress: WALLET, platform: 'ios' as const, enabled: true };
    await ensurePushRegistration(input, deps(fetchImpl, TOKEN));
    expect(await ensurePushRegistration(input, deps(fetchImpl, 'ExponentPushToken[new-token]'))).toEqual({
      ok: true,
      reason: 'registered',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('re-registers when the active wallet changes', async () => {
    const fetchImpl = makeFetch();
    await ensurePushRegistration({ walletAddress: WALLET, platform: 'ios', enabled: true }, deps(fetchImpl));
    await ensurePushRegistration(
      { walletAddress: '0x0000000000000000000000000000000000000002', platform: 'ios', enabled: true },
      deps(fetchImpl),
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('registers enabled:false once when the user opts out, then stays quiet', async () => {
    const fetchImpl = makeFetch();
    await ensurePushRegistration({ walletAddress: WALLET, platform: 'ios', enabled: true }, deps(fetchImpl));
    expect(
      await ensurePushRegistration({ walletAddress: WALLET, platform: 'ios', enabled: false }, deps(fetchImpl)),
    ).toEqual({ ok: true, reason: 'registered' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const lastBody = JSON.parse(fetchImpl.mock.calls[1][1].body as string) as { enabled: boolean };
    expect(lastBody.enabled).toBe(false);
    expect(
      await ensurePushRegistration({ walletAddress: WALLET, platform: 'ios', enabled: false }, deps(fetchImpl)),
    ).toEqual({ ok: true, reason: 'nothing-to-unregister' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does nothing on web, with no wallet, or with no token (permission not granted)', async () => {
    const fetchImpl = makeFetch();
    expect(
      await ensurePushRegistration({ walletAddress: WALLET, platform: 'web', enabled: true }, deps(fetchImpl)),
    ).toEqual({ ok: false, reason: 'web' });
    expect(
      await ensurePushRegistration({ walletAddress: '', platform: 'ios', enabled: true }, deps(fetchImpl)),
    ).toEqual({ ok: false, reason: 'no-wallet' });
    const noTokenDeps: PushDeps = {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      notificationsApi: makeApi({ getExpoPushTokenAsync: jest.fn(async () => { throw new Error('no permission'); }) }),
    };
    expect(
      await ensurePushRegistration({ walletAddress: WALLET, platform: 'ios', enabled: true }, noTokenDeps),
    ).toEqual({ ok: false, reason: 'no-token' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('permission flow', () => {
  it('reads the current permission without asking', async () => {
    const api = makeApi({ getPermissionsAsync: jest.fn(async () => ({ status: 'denied' })) });
    expect(await getPushPermission({ notificationsApi: api })).toBe('denied');
    expect(api.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('asks only when not already granted, and does not ask twice when granted', async () => {
    const api = makeApi({ getPermissionsAsync: jest.fn(async () => ({ status: 'granted' })) });
    expect(await requestPushPermission({ notificationsApi: api })).toBe('granted');
    expect(api.requestPermissionsAsync).not.toHaveBeenCalled();

    const api2 = makeApi();
    expect(await requestPushPermission({ notificationsApi: api2 })).toBe('granted');
    expect(api2.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  });

  it('falls back to the app.json project id when expo-constants cannot be read', async () => {
    expect(await getPushProjectId({})).toBe(EAS_PROJECT_ID);
    expect(await getPushProjectId({ projectIdReader: async () => 'custom-project-id' })).toBe('custom-project-id');
  });
});

describe('promptForPushPermissionOnce — first Home visit only', () => {
  it('prompts once when undecided, then never again', async () => {
    const api = makeApi();
    const deps = { notificationsApi: api };
    await expect(promptForPushPermissionOnce(deps)).resolves.toEqual({ prompted: true, permission: 'granted' });
    expect(api.requestPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(await hasAskedPushPermission()).toBe(true);
    // Second visit: no second prompt, even with a fresh api.
    const api2 = makeApi();
    await expect(promptForPushPermissionOnce({ notificationsApi: api2 })).resolves.toEqual({
      prompted: false,
      permission: 'undetermined',
    });
    expect(api2.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('never prompts when permission is already granted or denied — and still records the ask', async () => {
    const granted = makeApi({ getPermissionsAsync: jest.fn(async () => ({ status: 'granted' })) });
    await expect(promptForPushPermissionOnce({ notificationsApi: granted })).resolves.toEqual({
      prompted: false,
      permission: 'granted',
    });
    expect(granted.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(await hasAskedPushPermission()).toBe(true);

    await kvDelete(PUSH_PERMISSION_ASKED_KEY);
    const denied = makeApi({ getPermissionsAsync: jest.fn(async () => ({ status: 'denied' })) });
    await expect(promptForPushPermissionOnce({ notificationsApi: denied })).resolves.toEqual({
      prompted: false,
      permission: 'denied',
    });
    expect(denied.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(await hasAskedPushPermission()).toBe(true);
  });

  it('a failed request still records the ask, so it never nags on later visits', async () => {
    const api = makeApi({
      requestPermissionsAsync: jest.fn(async () => {
        throw new Error('native prompt failed');
      }),
    });
    await expect(promptForPushPermissionOnce({ notificationsApi: api })).resolves.toEqual({
      prompted: true,
      permission: 'undetermined',
    });
    expect(await hasAskedPushPermission()).toBe(true);
    const api2 = makeApi();
    await expect(promptForPushPermissionOnce({ notificationsApi: api2 })).resolves.toEqual({
      prompted: false,
      permission: 'undetermined',
    });
    expect(api2.requestPermissionsAsync).not.toHaveBeenCalled();
  });
});

describe('Home asks once (source guarantee)', () => {
  it('Home prompts through promptForPushPermissionOnce on focus, only with a wallet and alerts on', () => {
    const src = fs.readFileSync(path.join(SRC, 'app/(tabs)/index.tsx'), 'utf8');
    expect(src).toContain('promptForPushPermissionOnce');
    expect(src).toContain('if (!walletAddress || !settings.pushEnabled) return;');
    // The once-helper owns the flag — Home never asks the system
    // directly and never re-prompts.
    expect(src).not.toContain('requestPushPermission');
    expect(src).not.toContain('requestPermissionsAsync');
  });
});

describe('decidePushToggle — permission toggle behaviour', () => {
  it('turning off is always allowed', () => {
    expect(decidePushToggle({ turningOn: false, permission: 'granted' })).toEqual({
      nextEnabled: false,
      needsPermissionRequest: false,
      needsSystemSettings: false,
    });
  });

  it('turning on with denied permission stays off and points at system settings', () => {
    expect(decidePushToggle({ turningOn: true, permission: 'denied' })).toEqual({
      nextEnabled: false,
      needsPermissionRequest: false,
      needsSystemSettings: true,
    });
  });

  it('turning on with undetermined permission requests it', () => {
    expect(decidePushToggle({ turningOn: true, permission: 'undetermined' })).toEqual({
      nextEnabled: true,
      needsPermissionRequest: true,
      needsSystemSettings: false,
    });
  });

  it('turning on with granted permission just turns on', () => {
    expect(decidePushToggle({ turningOn: true, permission: 'granted' })).toEqual({
      nextEnabled: true,
      needsPermissionRequest: false,
      needsSystemSettings: false,
    });
  });
});

describe('tap routing', () => {
  it('routes tx, token, lock and notifications data to the right screen', () => {
    expect(routePathForNotification({ screen: 'tx', hash: '0xabc' })).toBe('/tx/0xabc');
    expect(routePathForNotification({ screen: 'token', symbol: 'USDC' })).toBe('/token/USDC');
    expect(routePathForNotification({ screen: 'lock', lockId: 'onchain-arc-mainnet-1' })).toBe(
      '/vault/onchain-arc-mainnet-1',
    );
    expect(routePathForNotification({ screen: 'notifications' })).toBe('/notifications');
  });

  it('falls back to Home for unknown or missing data', () => {
    expect(routePathForNotification({ screen: 'other' })).toBe('/(tabs)');
    expect(routePathForNotification({})).toBe('/(tabs)');
    expect(routePathForNotification(null)).toBe('/(tabs)');
    expect(routePathForNotification({ screen: 'tx' })).toBe('/(tabs)');
  });

  it('route data carries strings only — never a token or secret', () => {
    const data = routeDataForAlert({ screen: 'tx', hash: '0xabc' });
    expect(data).toEqual({ screen: 'tx', hash: '0xabc' });
    expect(JSON.stringify(data)).not.toContain('ExponentPushToken');
  });
});

describe('showLocalAlert', () => {
  it('schedules a local notification with the alert copy and route data', async () => {
    const api = makeApi();
    await showLocalAlert(
      {
        key: 'send-confirmed-0xabc',
        title: 'Sent 50 USDC',
        body: 'You sent 50 USDC.',
        kind: 'info',
        route: { screen: 'tx', hash: '0xabc' },
        at: Date.now(),
      },
      { notificationsApi: api },
    );
    expect(api.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    const req = api.scheduleNotificationAsync.mock.calls[0][0] as {
      content: { title: string; body: string; data: Record<string, string> };
      trigger: null;
    };
    expect(req.content.title).toBe('Sent 50 USDC');
    expect(req.content.data).toEqual({ screen: 'tx', hash: '0xabc' });
    expect(req.trigger).toBeNull();
  });
});
