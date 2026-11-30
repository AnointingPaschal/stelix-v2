/**
 * Unit tests for the Circle UCW client (src/lib/circle.ts).
 * Pure config gating, support decisions, challenge payload shapes and
 * the admin-Worker API client. The native SDK cannot load under Jest
 * (its top-level requireNativeModule needs a native build), so the
 * SDK module is mocked below and loadCircleSdk is exercised through
 * injected loaders plus the mock; probeCircleSupport only with
 * injected detectors, so Expo Go gating is tested without touching a
 * native module.
 * Run: npx jest src/lib/__tests__/circle.test.ts --runInBand
 */
import {
  CIRCLE_ARC_MAINNET,
  CIRCLE_AUTH_METHOD_LABELS,
  CIRCLE_BACKEND_NOT_READY_MESSAGE,
  CIRCLE_GATEWAY_MINTER_ARC_MAINNET,
  CIRCLE_GATEWAY_WALLET_ARC_MAINNET,
  CIRCLE_LINKED_METHOD_ORDER,
  CIRCLE_NEW_WALLET_ACCOUNT_TYPE,
  CIRCLE_USDC_ARC_MAINNET,
  DEFAULT_CIRCLE_AUTH_METHODS,
  WORKER_CHALLENGE_TYPE,
  awaitNewWallet,
  awaitWalletCreation,
  buildContractExecutionChallengeRequest,
  buildCreateWalletChallengeRequest,
  buildSetPinChallengeRequest,
  buildSignTypedDataChallengeRequest,
  buildTransferChallengeRequest,
  circleApi,
  CircleApiError,
  clearCircleSdkCache,
  createCircleSession,
  createCircleUser,
  decideCircleSupport,
  deriveCircleLoginUserId,
  getCircleAppId,
  getCircleConfig,
  getCircleSdkDeviceId,
  getOrCreateCircleDeviceUserId,
  isCircleChallengeInProgressError,
  isCircleConfigured,
  isCircleLoginMethodError,
  isCircleScaWallet,
  listCircleWallets,
  loadCircleSdk,
  newCircleDeviceUserId,
  newCircleIdempotencyKey,
  parseCircleAuthMethods,
  parseCircleChallenge,
  parseCircleDeviceToken,
  parseCircleLoginResult,
  parseCircleRefreshedSession,
  parseCircleSignInCredentials,
  parseCircleUser,
  parseCircleUserSession,
  parseCircleWallets,
  parseLinkedMethods,
  performSocialLogin,
  probeCircleSupport,
  recordLinkedMethod,
  refreshCircleLoginSession,
  requestCircleDeviceToken,
  selectActiveCircleWallet,
  verifyCircleOtp,
  visibleCircleAuthMethods,
  type CircleSdk,
  type CircleWallet,
} from '../circle';
// The two imports below are NOT duplicates: the first is the .web
// implementation, the second is the platform-resolved stub (native +
// Jest). The linter's resolver collapses both paths to the .web file,
// but Metro/Jest resolve them differently, and both exports must exist.
// eslint-disable-next-line import/no-duplicates
import { dismissCircleChallengeUi } from '../circleWebSdk.web';
// eslint-disable-next-line import/no-duplicates
import { dismissCircleChallengeUi as dismissCircleChallengeUiStub } from '../circleWebSdk';

jest.mock('@circle-fin/w3s-pw-react-native-sdk', () => ({
  WalletSdk: {
    init: jest.fn(async () => undefined),
    execute: jest.fn(),
    setBiometricsPin: jest.fn(),
    deviceId: 'mock-device-id',
    getDeviceId: jest.fn(() => 'mock-device-id'),
    performLogin: jest.fn(),
    verifyOTP: jest.fn(),
    performLogout: jest.fn(),
  },
}));

const realFetch = global.fetch;

afterEach(() => {
  global.fetch = realFetch;
  clearCircleSdkCache();
  delete (process.env as Record<string, string | undefined>).EXPO_PUBLIC_CIRCLE_APP_ID;
});

describe('config gating', () => {
  it('defaults to the user-supplied Circle App ID when no env var is set', () => {
    expect(getCircleAppId()).toBe('d15deb9f-8d3c-5c06-be01-de05897d30ea');
    expect(isCircleConfigured()).toBe(true);
    expect(isCircleConfigured('')).toBe(false);
  });

  it('isCircleConfigured is true when an App ID is provided', () => {
    process.env.EXPO_PUBLIC_CIRCLE_APP_ID = 'test-app-id';
    expect(isCircleConfigured()).toBe(true);
    expect(isCircleConfigured('  other-id  ')).toBe(true);
  });

  it('never invents an App ID — the only default is the user-supplied one', () => {
    // No other default / fallback App ID exists anywhere in the module.
    expect(getCircleAppId()).toBe('d15deb9f-8d3c-5c06-be01-de05897d30ea');
  });
});

describe('decideCircleSupport', () => {
  it('web is ready when the Web SDK loaded (PIN path, 2026-11-30)', () => {
    const d = decideCircleSupport({ isWeb: true, isExpoGo: false, configured: true, sdkAvailable: true });
    expect(d.status).toBe('ready');
    expect(d.message).toBe('');
  });

  it('web without a working Web SDK stays unavailable', () => {
    const d = decideCircleSupport({ isWeb: true, isExpoGo: false, configured: true, sdkAvailable: false });
    expect(d.status).toBe('web');
    // Silent rule (2026-11-29): never names the platform — just
    // "not available right now", like every other unavailable state.
    expect(d.message).toMatch(/not available right now/i);
    expect(d.message).not.toMatch(/on web/i);
  });

  it('Expo Go is ruled out before the SDK is ever attempted', () => {
    const d = decideCircleSupport({ isWeb: false, isExpoGo: true, configured: true, sdkAvailable: true });
    expect(d.status).toBe('expo-go');
    // Silent rule (2026-11-29): user-facing text never names Expo Go
    // or explains how anything works — just "not available right now".
    expect(d.message).toMatch(/not available right now/i);
    expect(d.message).not.toMatch(/expo go/i);
  });

  it('unconfigured beats sdk-missing: no App ID means "not available"', () => {
    const d = decideCircleSupport({ isWeb: false, isExpoGo: false, configured: false, sdkAvailable: false });
    expect(d.status).toBe('not-configured');
    // Silent rule (2026-11-29): user-facing text never names setup
    // state or explains how anything works — just "not available".
    expect(d.message).toMatch(/not available right now/i);
    expect(d.message).not.toMatch(/set up/i);
  });

  it('configured but no SDK means sdk-missing', () => {
    const d = decideCircleSupport({ isWeb: false, isExpoGo: false, configured: true, sdkAvailable: false });
    expect(d.status).toBe('sdk-missing');
  });

  it('ready only when native, configured and the SDK loaded', () => {
    const d = decideCircleSupport({ isWeb: false, isExpoGo: false, configured: true, sdkAvailable: true });
    expect(d.status).toBe('ready');
  });
});

describe('probeCircleSupport (injected detectors — Expo Go gating never crashes)', () => {
  it('Expo Go short-circuits: the SDK loader is never called', async () => {
    const loader = jest.fn(async () => {
      throw new Error('SDK loader must not run on Expo Go');
    });
    const res = await probeCircleSupport({
      isWeb: () => false,
      isExpoGo: async () => true,
      getAppId: async () => 'some-app-id',
      loadSdk: loader,
    });
    expect(res.status).toBe('expo-go');
    expect(loader).not.toHaveBeenCalled();
  });

  it('web attempts the SDK load: loader returning null stays web', async () => {
    const loader = jest.fn(async () => null);
    const res = await probeCircleSupport({
      isWeb: () => true,
      isExpoGo: async () => false,
      getAppId: async () => 'some-app-id',
      loadSdk: loader,
    });
    expect(res.status).toBe('web');
    expect(loader).toHaveBeenCalled();
  });

  it('web is ready when the Web SDK loads and init succeeds', async () => {
    const init = jest.fn(async () => undefined);
    const res = await probeCircleSupport({
      isWeb: () => true,
      isExpoGo: async () => false,
      getAppId: async () => 'app-id-123',
      loadSdk: async () => ({
        init,
        execute: jest.fn(),
        setBiometricsPin: jest.fn(),
        deviceId: 'dev-1',
        getDeviceId: () => 'dev-1',
        performLogin: jest.fn(),
        verifyOTP: jest.fn(),
        performLogout: jest.fn(),
      }),
    });
    expect(res.status).toBe('ready');
    expect(init).toHaveBeenCalledWith(
      expect.objectContaining({ appId: 'app-id-123' }),
    );
  });

  it('no App ID short-circuits before the SDK load', async () => {
    const loader = jest.fn(async () => null);
    const res = await probeCircleSupport({
      isWeb: () => false,
      isExpoGo: async () => false,
      getAppId: async () => '',
      loadSdk: loader,
    });
    expect(res.status).toBe('not-configured');
    expect(loader).not.toHaveBeenCalled();
  });

  it('ready when native + configured + SDK loads and init succeeds', async () => {
    const init = jest.fn(async () => undefined);
    const res = await probeCircleSupport({
      isWeb: () => false,
      isExpoGo: async () => false,
      getAppId: async () => 'app-id-123',
      loadSdk: async () => ({
        init,
        execute: jest.fn(),
        setBiometricsPin: jest.fn(),
        deviceId: 'dev-1',
        getDeviceId: () => 'dev-1',
        performLogin: jest.fn(),
        verifyOTP: jest.fn(),
        performLogout: jest.fn(),
      }),
    });
    expect(res.status).toBe('ready');
    expect(init).toHaveBeenCalledWith(
      expect.objectContaining({ appId: 'app-id-123' }),
    );
  });

  it('sdk-missing when the SDK loader returns null', async () => {
    const res = await probeCircleSupport({
      isWeb: () => false,
      isExpoGo: async () => false,
      getAppId: async () => 'app-id-123',
      loadSdk: async () => null,
    });
    expect(res.status).toBe('sdk-missing');
  });
});

describe('loadCircleSdk (real dynamic import, restored 2026-11-29)', () => {
  it('returns the mocked WalletSdk when called with no loader', async () => {
    // The module is jest.mocked above (the real native module cannot
    // load under Jest); the loader must surface its WalletSdk export.
    const sdk = await loadCircleSdk();
    expect(sdk).not.toBeNull();
    expect(typeof sdk?.init).toBe('function');
    expect(typeof sdk?.execute).toBe('function');
  });

  it('returns the injected loader SDK and caches it (loader called once)', async () => {
    const fake = {
      init: jest.fn(),
      execute: jest.fn(),
      setBiometricsPin: jest.fn(),
      deviceId: 'dev-1',
      getDeviceId: () => 'dev-1',
      performLogin: jest.fn(),
      verifyOTP: jest.fn(),
      performLogout: jest.fn(),
    };
    const loader = jest.fn(async () => ({ WalletSdk: fake }));
    const first = await loadCircleSdk(loader);
    const second = await loadCircleSdk(loader);
    expect(first).toBe(fake);
    expect(second).toBe(first);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('returns null when the loader throws — never throws itself', async () => {
    const loader = jest.fn(async () => {
      throw new Error('Cannot find native module');
    });
    await expect(loadCircleSdk(loader)).resolves.toBeNull();
  });

  it('returns null when the loaded module has no usable SDK', async () => {
    const loader = jest.fn(async () => ({}));
    await expect(loadCircleSdk(loader)).resolves.toBeNull();
  });
});

describe('challenge payload shapes', () => {
  it('SET_PIN challenge request carries the new-wallet account type (SCA)', () => {
    // PIN setup also creates the first wallet at Circle, so the
    // initialize challenge must carry the same type as creation —
    // otherwise the user would end up with an EOA wallet first and
    // an SCA wallet second.
    expect(CIRCLE_NEW_WALLET_ACCOUNT_TYPE).toBe('SCA');
    expect(buildSetPinChallengeRequest('user-1')).toEqual({
      type: 'SET_PIN',
      userId: 'user-1',
      accountType: 'SCA',
      blockchain: CIRCLE_ARC_MAINNET,
    });
    expect(buildSetPinChallengeRequest('user-1', 'EOA')).toEqual({
      type: 'SET_PIN',
      userId: 'user-1',
      accountType: 'EOA',
      blockchain: CIRCLE_ARC_MAINNET,
    });
  });

  it('CREATE_WALLET is SCA on ARC (Arc Mainnet) for new wallets', () => {
    expect(buildCreateWalletChallengeRequest('user-1')).toEqual({
      type: 'CREATE_WALLET',
      userId: 'user-1',
      blockchain: CIRCLE_ARC_MAINNET,
      accountType: 'SCA',
    });
    // The legacy type is only ever sent explicitly — new wallets
    // never default to it.
    expect(buildCreateWalletChallengeRequest('user-1', CIRCLE_ARC_MAINNET, 'EOA')).toEqual({
      type: 'CREATE_WALLET',
      userId: 'user-1',
      blockchain: CIRCLE_ARC_MAINNET,
      accountType: 'EOA',
    });
  });

  it('TRANSFER request carries wallet, destination, amount and USDC', () => {
    const req = buildTransferChallengeRequest({
      userId: 'user-1',
      walletId: 'wallet-1',
      to: '0x1111111111111111111111111111111111111111',
      amount: 12.5,
    });
    expect(req).toEqual({
      type: 'TRANSFER',
      userId: 'user-1',
      walletId: 'wallet-1',
      blockchain: CIRCLE_ARC_MAINNET,
      tokenSymbol: 'USDC',
      destinationAddress: '0x1111111111111111111111111111111111111111',
      amount: '12.5',
    });
  });

  it('TRANSFER rejects a bad recipient and a non-positive amount', () => {
    expect(() =>
      buildTransferChallengeRequest({ userId: 'u', walletId: 'w', to: 'not-an-address', amount: 1 }),
    ).toThrow(/valid recipient address/i);
    expect(() =>
      buildTransferChallengeRequest({ userId: 'u', walletId: 'w', to: '0x1111111111111111111111111111111111111111', amount: 0 }),
    ).toThrow(/greater than 0/i);
  });

  it('CONTRACT_EXECUTION request carries contract, signature, params and calldata', () => {
    const req = buildContractExecutionChallengeRequest({
      userId: 'user-1',
      walletId: 'wallet-1',
      contractAddress: '0x2222222222222222222222222222222222222222',
      abiFunctionSignature: 'approve(address,uint256)',
      abiParameters: ['0x3333333333333333333333333333333333333333', '1000000'],
      callData: '0x095ea7b3',
    });
    expect(req).toMatchObject({
      type: 'CONTRACT_EXECUTION',
      contractAddress: '0x2222222222222222222222222222222222222222',
      abiFunctionSignature: 'approve(address,uint256)',
      callData: '0x095ea7b3',
    });
    expect(req.abiParameters).toEqual(['0x3333333333333333333333333333333333333333', '1000000']);
  });

  it('CONTRACT_EXECUTION rejects a bad contract address and non-hex calldata', () => {
    const base = {
      userId: 'u',
      walletId: 'w',
      contractAddress: '0x2222222222222222222222222222222222222222',
      abiFunctionSignature: 'approve(address,uint256)',
      abiParameters: [] as unknown[],
      callData: '0x095ea7b3',
    };
    expect(() => buildContractExecutionChallengeRequest({ ...base, contractAddress: 'bad' })).toThrow(/valid contract address/i);
    expect(() => buildContractExecutionChallengeRequest({ ...base, callData: 'not-hex' })).toThrow(/0x hex/i);
  });

  it('SIGN_TYPED_DATA request carries wallet, typed data and memo', () => {
    const typedData = JSON.stringify({
      domain: { name: 'GatewayWallet', version: '1' },
      types: {},
      primaryType: 'BurnIntent',
      message: { maxFee: '1' },
    });
    const req = buildSignTypedDataChallengeRequest({
      userId: 'user-1',
      walletId: 'wallet-1',
      typedData,
      memo: 'Send 10 USDC',
    });
    expect(req).toEqual({
      type: 'SIGN_TYPED_DATA',
      userId: 'user-1',
      walletId: 'wallet-1',
      blockchain: CIRCLE_ARC_MAINNET,
      typedData,
      memo: 'Send 10 USDC',
    });
  });

  it('SIGN_TYPED_DATA rejects bad typed data and a missing wallet', () => {
    const good = JSON.stringify({
      domain: { name: 'GatewayWallet', version: '1' },
      types: {},
      primaryType: 'BurnIntent',
      message: {},
    });
    expect(() =>
      buildSignTypedDataChallengeRequest({ userId: 'u', walletId: 'w', typedData: 'not-json' }),
    ).toThrow(/EIP-712/i);
    expect(() =>
      buildSignTypedDataChallengeRequest({ userId: 'u', walletId: 'w', typedData: JSON.stringify({}) }),
    ).toThrow(/EIP-712/i);
    expect(() =>
      buildSignTypedDataChallengeRequest({ userId: 'u', walletId: '', typedData: good }),
    ).toThrow(/wallet is required/i);
  });

  it('mobile challenge types map to the Worker camelCase names', () => {
    expect(WORKER_CHALLENGE_TYPE).toEqual({
      SET_PIN: 'initialize',
      CREATE_WALLET: 'createWallet',
      TRANSFER: 'transfer',
      CONTRACT_EXECUTION: 'executeContract',
      SIGN_TYPED_DATA: 'signTypedData',
    });
  });
});

describe('response parsing', () => {
  it('parseCircleUserSession accepts a full session, rejects partial ones', () => {
    expect(
      parseCircleUserSession({ userId: 'u1', userToken: 'tok', encryptionKey: 'key' }),
    ).toEqual({ userId: 'u1', userToken: 'tok', encryptionKey: 'key' });
    expect(parseCircleUserSession({ userId: 'u1', userToken: 'tok' })).toBeNull();
    expect(parseCircleUserSession(null)).toBeNull();
  });

  it('parseCircleChallenge requires a challengeId', () => {
    expect(parseCircleChallenge({ challengeId: 'c1', type: 'TRANSFER' })).toEqual({
      challengeId: 'c1',
      type: 'TRANSFER',
    });
    expect(parseCircleChallenge({})).toBeNull();
    // An unknown type used to silently map to CREATE_WALLET — it now
    // rejects honestly instead of executing the wrong challenge.
    expect(parseCircleChallenge({ challengeId: 'c1', type: 'UNKNOWN_TYPE' })).toBeNull();
  });

  it('parseCircleChallenge normalises the Worker camelCase type names', () => {
    expect(parseCircleChallenge({ challengeId: 'c1', type: 'signTypedData' })).toEqual({
      challengeId: 'c1',
      type: 'SIGN_TYPED_DATA',
    });
    expect(parseCircleChallenge({ challengeId: 'c1', type: 'executeContract' })).toEqual({
      challengeId: 'c1',
      type: 'CONTRACT_EXECUTION',
    });
    expect(parseCircleChallenge({ challengeId: 'c1', type: 'initialize' })).toEqual({
      challengeId: 'c1',
      type: 'SET_PIN',
    });
  });

  it('parseCircleUser accepts the users mapping, rejects partial ones', () => {
    expect(parseCircleUser({ userId: 'u1', circleUserId: 'c-uuid' })).toEqual({
      userId: 'u1',
      circleUserId: 'c-uuid',
    });
    expect(parseCircleUser({ userId: 'u1' })).toBeNull();
    expect(parseCircleUser(null)).toBeNull();
  });

  it('parseCircleWallets returns only well-formed wallets, never fakes one', () => {
    expect(parseCircleWallets([])).toEqual([]);
    expect(parseCircleWallets({ wallets: [] })).toEqual([]);
    expect(
      parseCircleWallets([
        { id: 'w1', address: '0xabc', blockchain: 'ARC', state: 'LIVE', accountType: 'EOA' },
        { id: 'w2' },
        'junk',
      ]),
    ).toEqual([
      { id: 'w1', address: '0xabc', blockchain: 'ARC', state: 'LIVE', accountType: 'EOA' },
    ]);
  });

  it('parseCircleWallets keeps SCA, normalises anything else to EOA', () => {
    // A wallet is only treated as SCA when Circle says so — a
    // missing or unknown value (old backend) is the legacy type.
    expect(
      parseCircleWallets([
        { id: 'w1', address: '0xabc', blockchain: 'ARC', state: 'LIVE', accountType: 'SCA' },
        { id: 'w2', address: '0xdef', blockchain: 'ARC', state: 'LIVE' },
        { id: 'w3', address: '0x123', blockchain: 'ARC', state: 'LIVE', accountType: 'weird' },
      ]),
    ).toEqual([
      { id: 'w1', address: '0xabc', blockchain: 'ARC', state: 'LIVE', accountType: 'SCA' },
      { id: 'w2', address: '0xdef', blockchain: 'ARC', state: 'LIVE', accountType: 'EOA' },
      { id: 'w3', address: '0x123', blockchain: 'ARC', state: 'LIVE', accountType: 'EOA' },
    ]);
    expect(isCircleScaWallet({ accountType: 'SCA' })).toBe(true);
    expect(isCircleScaWallet({ accountType: 'EOA' })).toBe(false);
    expect(isCircleScaWallet(null)).toBe(false);
  });

  it('selectActiveCircleWallet handles SCA and EOA side by side', () => {
    const eoa = { id: 'eoa', address: '0xeoa', blockchain: 'ARC', state: 'LIVE', accountType: 'EOA' as const };
    const sca = { id: 'sca', address: '0xsca', blockchain: 'ARC', state: 'LIVE', accountType: 'SCA' as const };
    const otherChain = { id: 'oc', address: '0xoc', blockchain: 'ETH', state: 'LIVE', accountType: 'SCA' as const };
    // SCA preferred when both exist (either order in the list).
    expect(selectActiveCircleWallet([eoa, sca])).toBe(sca);
    expect(selectActiveCircleWallet([sca, eoa])).toBe(sca);
    // A lone legacy EOA wallet keeps working — no SCA required.
    expect(selectActiveCircleWallet([eoa])).toBe(eoa);
    expect(selectActiveCircleWallet([otherChain, eoa])).toBe(eoa);
    // Any Arc wallet beats a non-Arc one; empty list is null.
    expect(selectActiveCircleWallet([otherChain])).toBe(otherChain);
    expect(selectActiveCircleWallet([])).toBeNull();
  });
});

describe('circleApi (admin Worker client)', () => {
  it('a 404 means the backend is not set up yet — honest, not a wallet error', async () => {
    global.fetch = jest.fn(async () => new Response('Not Found', { status: 404 }));
    await expect(circleApi('/api/circle/users', { method: 'POST' })).rejects.toThrow(
      CIRCLE_BACKEND_NOT_READY_MESSAGE,
    );
  });

  it('a 501 is the same honest "not set up yet"', async () => {
    global.fetch = jest.fn(async () => new Response('', { status: 501 }));
    const err = await circleApi('/api/circle/config').catch((e) => e);
    expect(err).toBeInstanceOf(CircleApiError);
    expect((err as CircleApiError).message).toBe(CIRCLE_BACKEND_NOT_READY_MESSAGE);
  });

  it('an offline fetch becomes a CircleApiError, never a raw TypeError', async () => {
    global.fetch = jest.fn(async () => {
      throw new TypeError('Network request failed');
    });
    await expect(circleApi('/api/circle/wallets')).rejects.toBeInstanceOf(CircleApiError);
  });

  it('a non-200 with an error body surfaces the backend message', async () => {
    global.fetch = jest.fn(
      async () => new Response(JSON.stringify({ error: 'Circle App ID missing on server' }), { status: 500 }),
    );
    await expect(circleApi('/api/circle/users', { method: 'POST' })).rejects.toThrow(
      'Circle App ID missing on server',
    );
  });

  it('a 200 returns the parsed body', async () => {
    global.fetch = jest.fn(
      async () => new Response(JSON.stringify({ configured: true }), { status: 200 }),
    );
    await expect(circleApi('/api/circle/config')).resolves.toEqual({ configured: true });
  });

  it('listCircleWallets returns [] when the backend has no wallets (never a fake)', async () => {
    global.fetch = jest.fn(async () => new Response(JSON.stringify([]), { status: 200 }));
    await expect(listCircleWallets('user-1')).resolves.toEqual([]);
  });

  it('getCircleConfig returns the backend setup flag on 200, null on 404', async () => {
    global.fetch = jest.fn(
      async () => new Response(JSON.stringify({ configured: false, appIdConfigured: true, blockchains: ['ARC'] }), { status: 200 }),
    );
    await expect(getCircleConfig()).resolves.toEqual({
      configured: false,
      appIdConfigured: true,
      blockchains: ['ARC'],
    });
    global.fetch = jest.fn(async () => new Response('Not Found', { status: 404 }));
    await expect(getCircleConfig()).resolves.toBeNull();
  });
});

describe('Circle Gateway addresses (verified, wired 2026-11-29 — see lib/gateway.ts)', () => {
  it('Arc Mainnet Gateway + USDC addresses are well-formed 0x addresses', () => {
    for (const addr of [
      CIRCLE_GATEWAY_WALLET_ARC_MAINNET,
      CIRCLE_GATEWAY_MINTER_ARC_MAINNET,
      CIRCLE_USDC_ARC_MAINNET,
    ]) {
      expect(addr).toMatch(/^0x[0-9a-fA-F]{40}$/);
    }
    expect(CIRCLE_USDC_ARC_MAINNET).toBe('0x3600000000000000000000000000000000000000');
    expect(CIRCLE_GATEWAY_WALLET_ARC_MAINNET).toBe('0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE');
    expect(CIRCLE_GATEWAY_MINTER_ARC_MAINNET).toBe('0x2222222d7164433c4C09B0b0D809a9b52C04C205');
  });
});

describe('device user id + session (fixed 2026-11-29 — see CIRCLE.md)', () => {
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it('newCircleDeviceUserId is a UUID v4', () => {
    expect(newCircleDeviceUserId()).toMatch(UUID_RE);
    expect(newCircleDeviceUserId()).not.toBe(newCircleDeviceUserId());
  });

  it('getOrCreateCircleDeviceUserId is stable across calls (same device, same id)', async () => {
    const first = await getOrCreateCircleDeviceUserId();
    expect(first).toMatch(UUID_RE);
    expect(await getOrCreateCircleDeviceUserId()).toBe(first);
  });

  it('createCircleUser posts the device userId and returns the mapping only — no session', async () => {
    const seen: { url: string; body: unknown }[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response(JSON.stringify({ ok: true, userId: 'dev-uuid-1', circleUserId: 'circle-uuid-1' }), { status: 201 });
    });
    const rec = await createCircleUser('dev-uuid-1');
    expect(rec).toEqual({ userId: 'dev-uuid-1', circleUserId: 'circle-uuid-1' });
    expect(seen[0].url).toContain('/api/circle/users');
    expect(seen[0].body).toEqual({ userId: 'dev-uuid-1' });
  });

  it('createCircleSession posts to /api/circle/session and stamps issuedAt', async () => {
    global.fetch = jest.fn(async () => new Response(
      JSON.stringify({ userId: 'dev-uuid-1', userToken: 'tok', encryptionKey: 'key' }),
      { status: 200 },
    ));
    const before = Date.now();
    const session = await createCircleSession('dev-uuid-1');
    expect(session.userId).toBe('dev-uuid-1');
    expect(session.userToken).toBe('tok');
    expect(session.encryptionKey).toBe('key');
    expect(session.issuedAt).toBeGreaterThanOrEqual(before);
    expect(session.issuedAt).toBeLessThanOrEqual(Date.now());
  });

  it('createCircleSession rejects a body without the session secrets', async () => {
    global.fetch = jest.fn(async () => new Response(
      JSON.stringify({ userId: 'dev-uuid-1', circleUserId: 'circle-uuid-1' }),
      { status: 200 },
    ));
    await expect(createCircleSession('dev-uuid-1')).rejects.toThrow(/did not respond as expected/i);
  });
});

describe('social / email sign-in — auth-method config gating (Item 3)', () => {
  it('defaults to PIN-only — a social / email button is never shown on a guess', () => {
    expect(DEFAULT_CIRCLE_AUTH_METHODS).toEqual({
      pin: true,
      google: false,
      apple: false,
      facebook: false,
      emailOtp: false,
    });
    expect(visibleCircleAuthMethods(DEFAULT_CIRCLE_AUTH_METHODS, [])).toEqual(['pin']);
  });

  it('parseCircleAuthMethods accepts a full flags object, rejects a malformed one', () => {
    expect(
      parseCircleAuthMethods({ pin: true, google: true, apple: false, facebook: false, emailOtp: true }),
    ).toEqual({ pin: true, google: true, apple: false, facebook: false, emailOtp: true });
    expect(parseCircleAuthMethods({ pin: true, google: 'yes', apple: false, facebook: false, emailOtp: false })).toBeNull();
    expect(parseCircleAuthMethods({ pin: true })).toBeNull();
    expect(parseCircleAuthMethods(null)).toBeNull();
  });

  it('visible methods render in order (PIN first) minus hidden ones', () => {
    const methods = { pin: true, google: true, apple: true, facebook: false, emailOtp: true };
    expect(visibleCircleAuthMethods(methods, [])).toEqual(['pin', 'google', 'apple', 'emailOtp']);
    expect(visibleCircleAuthMethods(methods, ['google'])).toEqual(['pin', 'apple', 'emailOtp']);
    expect(visibleCircleAuthMethods(methods, ['pin', 'google', 'apple', 'emailOtp'])).toEqual([]);
  });

  it('labels exist for every method', () => {
    expect(CIRCLE_AUTH_METHOD_LABELS).toEqual({
      pin: 'PIN',
      google: 'Google',
      apple: 'Apple',
      facebook: 'Facebook',
      emailOtp: 'Email',
    });
  });

  it('getCircleConfig parses authMethods, and falls back when an old backend omits them', async () => {
    global.fetch = jest.fn(
      async () =>
        new Response(
          JSON.stringify({
            configured: true,
            authMethods: { pin: true, google: true, apple: false, facebook: false, emailOtp: true },
          }),
          { status: 200 },
        ),
    );
    const cfg = await getCircleConfig();
    expect(cfg?.authMethods).toEqual({ pin: true, google: true, apple: false, facebook: false, emailOtp: true });
    global.fetch = jest.fn(async () => new Response(JSON.stringify({ configured: true }), { status: 200 }));
    expect((await getCircleConfig())?.authMethods).toBeUndefined();
  });
});

describe('social / email sign-in — login results + identity (Item 3)', () => {
  const fullLogin = {
    userToken: 'login-token',
    encryptionKey: 'login-key',
    refreshToken: 'login-refresh',
    oauthInfo: {
      provider: 'Google',
      socialUserUUID: 'social-uuid-1',
      socialUserInfo: { name: 'Test User', email: 'Test@Example.com' },
    },
  };

  it('parseCircleLoginResult flattens the SDK LoginResult', () => {
    expect(parseCircleLoginResult(fullLogin)).toEqual({
      userToken: 'login-token',
      encryptionKey: 'login-key',
      refreshToken: 'login-refresh',
      provider: 'Google',
      socialUserUUID: 'social-uuid-1',
      email: 'Test@Example.com',
      name: 'Test User',
    });
  });

  it('parseCircleLoginResult rejects a result without the session secrets', () => {
    expect(parseCircleLoginResult({ userToken: 'tok' })).toBeNull();
    expect(parseCircleLoginResult({ oauthInfo: { provider: 'Google' } })).toBeNull();
    expect(parseCircleLoginResult(null)).toBeNull();
  });

  it('deriveCircleLoginUserId keys social users by provider + UUID, email users by address', () => {
    expect(deriveCircleLoginUserId({ provider: 'Google', socialUserUUID: 'social-uuid-1' })).toBe(
      'social:Google:social-uuid-1',
    );
    expect(deriveCircleLoginUserId({ email: 'Test@Example.com' })).toBe('email:test@example.com');
    // A social result wins over the email inside it — the provider
    // identity is the stable key for that user.
    expect(
      deriveCircleLoginUserId({ provider: 'Apple', socialUserUUID: 'uuid-9', email: 'a@b.co' }),
    ).toBe('social:Apple:uuid-9');
    expect(deriveCircleLoginUserId({})).toBeNull();
    expect(deriveCircleLoginUserId({ provider: 'Google' })).toBeNull();
  });

  it('155720 / 155721 mean "method not set up" (string or numeric code); other errors do not', () => {
    expect(isCircleLoginMethodError({ code: '155720', message: 'social login failed' })).toBe(true);
    expect(isCircleLoginMethodError({ code: 155721, message: 'login info missing' })).toBe(true);
    expect(isCircleLoginMethodError({ code: '155106', message: 'user already exists' })).toBe(false);
    expect(isCircleLoginMethodError({ message: 'no code' })).toBe(false);
    expect(isCircleLoginMethodError(new Error('boom'))).toBe(false);
    expect(isCircleLoginMethodError(null)).toBe(false);
  });

  it('getCircleSdkDeviceId prefers getDeviceId(), falls back to the property, empty when neither', () => {
    const base = {
      init: jest.fn(),
      execute: jest.fn(),
      setBiometricsPin: jest.fn(),
      performLogin: jest.fn(),
      verifyOTP: jest.fn(),
      performLogout: jest.fn(),
    } as unknown as CircleSdk;
    expect(getCircleSdkDeviceId({ ...base, deviceId: 'prop-id', getDeviceId: () => 'fn-id' })).toBe('fn-id');
    expect(getCircleSdkDeviceId({ ...base, deviceId: 'prop-id', getDeviceId: () => '' })).toBe('prop-id');
    expect(getCircleSdkDeviceId({ ...base, deviceId: '', getDeviceId: () => '' })).toBe('');
  });

  it('newCircleIdempotencyKey is a UUID v4', () => {
    expect(newCircleIdempotencyKey()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

describe('social / email sign-in — SDK login wrappers (Item 3)', () => {
  function fakeSdk(impl: {
    performLogin?: (provider: string, dt: string, dek: string, ok: (r: unknown) => void, err: (e: unknown) => void) => void;
    verifyOTP?: (otp: string, dt: string, dek: string, ok: (r: unknown) => void, err: (e: unknown) => void) => void;
  }): CircleSdk {
    return {
      init: jest.fn(),
      execute: jest.fn(),
      setBiometricsPin: jest.fn(),
      deviceId: 'dev-1',
      getDeviceId: () => 'dev-1',
      performLogin: jest.fn(impl.performLogin ?? (() => undefined)),
      verifyOTP: jest.fn(impl.verifyOTP ?? (() => undefined)),
      performLogout: jest.fn(),
    } as unknown as CircleSdk;
  }

  const loginResult = {
    userToken: 'login-token',
    encryptionKey: 'login-key',
    refreshToken: 'login-refresh',
    oauthInfo: { provider: 'Google', socialUserUUID: 'uuid-1', socialUserInfo: { email: 'u@example.com' } },
  };

  it('performSocialLogin resolves the parsed login result (callback style, not a promise)', async () => {
    const sdk = fakeSdk({
      performLogin: (_p, dt, dek, ok) => {
        expect(dt).toBe('device-token');
        expect(dek).toBe('device-key');
        ok(loginResult);
      },
    });
    await expect(performSocialLogin(sdk, 'Google', 'device-token', 'device-key')).resolves.toEqual({
      userToken: 'login-token',
      encryptionKey: 'login-key',
      refreshToken: 'login-refresh',
      provider: 'Google',
      socialUserUUID: 'uuid-1',
      email: 'u@example.com',
    });
    expect((sdk.performLogin as jest.Mock).mock.calls[0][0]).toBe('Google');
  });

  it('performSocialLogin rejects with the SDK error — code preserved for the 155720 hide', async () => {
    const sdk = fakeSdk({
      performLogin: (_p, _dt, _dek, _ok, err) => err({ code: '155720', message: 'social login failed' }),
    });
    const caught = await performSocialLogin(sdk, 'Facebook', 'dt', 'dk').catch((e) => e);
    expect(isCircleLoginMethodError(caught)).toBe(true);
  });

  it('verifyCircleOtp passes the typed code through (explicit-code path — the SDK does not prompt)', async () => {
    const sdk = fakeSdk({
      verifyOTP: (otp, _dt, _dek, ok) => {
        expect(otp).toBe('123456');
        ok({ userToken: 'otp-token', encryptionKey: 'otp-key', refreshToken: 'otp-refresh' });
      },
    });
    await expect(verifyCircleOtp(sdk, '123456', 'device-token', 'device-key')).resolves.toEqual({
      userToken: 'otp-token',
      encryptionKey: 'otp-key',
      refreshToken: 'otp-refresh',
    });
  });

  it('verifyCircleOtp rejects a wrong code with the SDK error', async () => {
    const sdk = fakeSdk({
      verifyOTP: (_otp, _dt, _dek, _ok, err) => err({ code: '155106', message: 'invalid OTP' }),
    });
    await expect(verifyCircleOtp(sdk, '000000', 'dt', 'dk')).rejects.toThrow(/invalid OTP/);
  });
});

describe('social / email sign-in — device-token + refresh endpoints (Item 3)', () => {
  it('parseCircleDeviceToken accepts the { data } envelope and the flat shape', () => {
    const pair = { deviceToken: 'dt', deviceEncryptionKey: 'dek' };
    expect(parseCircleDeviceToken({ data: pair })).toEqual(pair);
    expect(parseCircleDeviceToken(pair)).toEqual(pair);
    expect(parseCircleDeviceToken({ data: { deviceToken: 'dt' } })).toBeNull();
    expect(parseCircleDeviceToken(null)).toBeNull();
  });

  it('requestCircleDeviceToken posts social to the social route with deviceId + idempotencyKey', async () => {
    const seen: { url: string; body: unknown }[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response(JSON.stringify({ data: { deviceToken: 'dt', deviceEncryptionKey: 'dek' } }), { status: 200 });
    });
    await expect(requestCircleDeviceToken({ kind: 'social', deviceId: 'dev-1' })).resolves.toEqual({
      deviceToken: 'dt',
      deviceEncryptionKey: 'dek',
    });
    expect(seen[0].url).toContain('/api/circle/device-token/social');
    expect(seen[0].body).toMatchObject({ deviceId: 'dev-1' });
    expect((seen[0].body as { idempotencyKey: string }).idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[0].body).not.toHaveProperty('email');
  });

  it('requestCircleDeviceToken posts email to the email route and lowercases the address', async () => {
    const seen: { url: string; body: unknown }[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response(JSON.stringify({ data: { deviceToken: 'dt', deviceEncryptionKey: 'dek' } }), { status: 200 });
    });
    await requestCircleDeviceToken({ kind: 'email', deviceId: 'dev-1', email: 'Test@Example.com' });
    expect(seen[0].url).toContain('/api/circle/device-token/email');
    expect(seen[0].body).toMatchObject({ deviceId: 'dev-1', email: 'test@example.com' });
  });

  it('requestCircleDeviceToken refuses a bad email before any fetch', async () => {
    const fetchMock = jest.fn(async () => new Response('{}', { status: 200 }));
    global.fetch = fetchMock;
    await expect(requestCircleDeviceToken({ kind: 'email', deviceId: 'dev-1', email: 'not-an-email' })).rejects.toThrow(
      /valid email/i,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('parseCircleRefreshedSession accepts a rotated refreshToken and keeps its absence', () => {
    expect(parseCircleRefreshedSession({ userToken: 't', encryptionKey: 'k', refreshToken: 'r2' })).toEqual({
      userToken: 't',
      encryptionKey: 'k',
      refreshToken: 'r2',
    });
    expect(parseCircleRefreshedSession({ userToken: 't', encryptionKey: 'k' })).toEqual({
      userToken: 't',
      encryptionKey: 'k',
    });
    expect(parseCircleRefreshedSession({ userToken: 't' })).toBeNull();
  });

  it('refreshCircleLoginSession posts userToken + refreshToken and returns the new session', async () => {
    const seen: { url: string; body: unknown }[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response(
        JSON.stringify({ userToken: 'new-token', encryptionKey: 'new-key', refreshToken: 'new-refresh' }),
        { status: 200 },
      );
    });
    await expect(
      refreshCircleLoginSession({ userToken: 'old-token', refreshToken: 'old-refresh', deviceId: 'dev-1' }),
    ).resolves.toEqual({ userToken: 'new-token', encryptionKey: 'new-key', refreshToken: 'new-refresh' });
    expect(seen[0].url).toContain('/api/circle/session/refresh');
    expect(seen[0].body).toEqual({ userToken: 'old-token', refreshToken: 'old-refresh', deviceId: 'dev-1' });
  });

  it('refreshCircleLoginSession refuses without a refresh token', async () => {
    await expect(refreshCircleLoginSession({ userToken: 't', refreshToken: '' })).rejects.toThrow(/sign-in expired/i);
  });

  it('listCircleWallets sends the login userToken in a header (token path — no userId)', async () => {
    const seen: { url: string; headers: unknown }[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), headers: init?.headers });
      return new Response(
        JSON.stringify([{ id: 'w1', address: '0xabc', blockchain: 'ARC', state: 'LIVE', accountType: 'EOA' }]),
        { status: 200 },
      );
    });
    await expect(listCircleWallets(undefined, { userToken: 'login-token' })).resolves.toEqual([
      { id: 'w1', address: '0xabc', blockchain: 'ARC', state: 'LIVE', accountType: 'EOA' },
    ]);
    expect(seen[0].url).not.toContain('userId=');
    expect(seen[0].headers).toMatchObject({ 'X-Circle-User-Token': 'login-token' });
  });
});


describe('linked sign-in methods (Task 1b — redundancy, no SDK link API)', () => {
  it('parseLinkedMethods: empty / garbage / unknown methods → []', () => {
    expect(parseLinkedMethods(null)).toEqual([]);
    expect(parseLinkedMethods('pin')).toEqual([]);
    expect(parseLinkedMethods([{ method: 'carrier-pigeon' }])).toEqual([]);
  });

  it('parseLinkedMethods: keeps known methods, fills a missing label / time, normalises to render order', () => {
    const parsed = parseLinkedMethods([
      { method: 'emailOtp', label: 'a@b.com' },
      { method: 'google', label: 'x@gmail.com' },
      { method: 'pin' },
    ]);
    expect(parsed.map((m) => m.method)).toEqual(['pin', 'google', 'emailOtp']);
    expect(parsed[1].label).toBe('x@gmail.com');
    expect(parsed[2].linkedAt).toBe(0);
    expect(parsed[0].label).toBe(CIRCLE_AUTH_METHOD_LABELS.pin);
  });

  it('recordLinkedMethod: adds, never duplicates, keeps render order, refreshes label + time', () => {
    const added = recordLinkedMethod([], 'google', 'Google', 1000);
    expect(added).toEqual([{ method: 'google', label: 'Google', linkedAt: 1000 }]);
    const two = recordLinkedMethod([{ method: 'pin', label: 'PIN', linkedAt: 1 }], 'google', 'Google', 1000);
    expect(two.map((m) => m.method)).toEqual(['pin', 'google']);
    const deduped = recordLinkedMethod([{ method: 'google', label: 'Google', linkedAt: 1 }], 'google', 'Google', 5000);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].linkedAt).toBe(5000);
    const ordered = recordLinkedMethod(
      [{ method: 'google', label: 'Google', linkedAt: 1 }, { method: 'pin', label: 'PIN', linkedAt: 1 }],
      'emailOtp',
      'new@x.com',
      2000,
    );
    expect(ordered.map((m) => m.method)).toEqual(
      CIRCLE_LINKED_METHOD_ORDER.filter((m) => ['pin', 'google', 'emailOtp'].includes(m)),
    );
    const relabelled = recordLinkedMethod([{ method: 'emailOtp', label: 'old@x.com', linkedAt: 1 }], 'emailOtp', 'new@x.com', 3000);
    expect(relabelled[0].label).toBe('new@x.com');
    expect(relabelled[0].linkedAt).toBe(3000);
  });
});

describe('parseCircleSignInCredentials (Task 3 — public IDs + presence map, never secrets)', () => {
  it('returns null for a missing / non-object body', () => {
    expect(parseCircleSignInCredentials(null)).toBeNull();
    expect(parseCircleSignInCredentials('nope')).toBeNull();
  });

  it('parses public identifiers and the presence map', () => {
    const parsed = parseCircleSignInCredentials({
      googleWebClientId: '123456789012-abcdefghijklmnopqrstuvwxyz123456.apps.googleusercontent.com',
      facebookAppId: '1234567890123456',
      appleServicesId: 'com.stelix.signin',
      smtpHost: 'smtp.gmail.com',
      smtpPort: 587,
      smtpUsername: 'you@example.com',
      present: { googleWebClientId: true, facebookClientToken: true, smtpPassword: false },
    });
    expect(parsed?.googleWebClientId).toContain('.apps.googleusercontent.com');
    expect(parsed?.facebookAppId).toBe('1234567890123456');
    expect(parsed?.appleServicesId).toBe('com.stelix.signin');
    expect(parsed?.smtpPort).toBe(587);
    expect(parsed?.present.facebookClientToken).toBe(true);
    expect(parsed?.present.smtpPassword).toBe(false);
  });

  it('only the port is range-checked — identifiers are display-only on the phone (format is validated in the admin)', () => {
    const parsed = parseCircleSignInCredentials({
      googleWebClientId: 'not-a-client-id',
      smtpPort: 99999,
    });
    expect(parsed?.googleWebClientId).toBe('not-a-client-id');
    expect(parsed?.smtpPort).toBeNull();
    const stringPort = parseCircleSignInCredentials({ smtpPort: '587' });
    expect(stringPort?.smtpPort).toBeNull();
  });
});

describe('awaitWalletCreation (2026-11-30 — createWallet callback never fires on web)', () => {
  const wallet = (id: string): CircleWallet => ({
    id,
    address: '0x3837340b6a0f85fab1ed8a9987e09944330c053e',
    blockchain: CIRCLE_ARC_MAINNET,
    state: 'LIVE',
    accountType: 'SCA',
  });
  // The sleep never actually waits in tests — the poll loop advances
  // on list calls alone.
  const noSleep = () => Promise.resolve();

  it('returns the newly-appeared wallet even when the execute promise never settles', async () => {
    const never = new Promise<string>(() => {});
    const lists: CircleWallet[][] = [[], [wallet('new-id')]];
    const listWallets = jest.fn(async () => lists.shift() ?? []);
    const created = await awaitWalletCreation({
      execute: never,
      listWallets,
      beforeIds: new Set(),
      pollMs: 1,
      timeoutMs: 60_000,
      sleep: noSleep,
    });
    expect(created?.id).toBe('new-id');
    expect(listWallets).toHaveBeenCalledTimes(2);
  });

  it('ignores wallets that already existed before the challenge', async () => {
    const never = new Promise<string>(() => {});
    const old = wallet('old-id');
    const lists: CircleWallet[][] = [[old], [old, wallet('new-id')]];
    const listWallets = jest.fn(async () => lists.shift() ?? []);
    const created = await awaitWalletCreation({
      execute: never,
      listWallets,
      beforeIds: new Set(['old-id']),
      pollMs: 1,
      timeoutMs: 60_000,
      sleep: noSleep,
    });
    expect(created?.id).toBe('new-id');
  });

  it('returns null when the execute resolves first and no new wallet appears (normal path)', async () => {
    const created = await awaitWalletCreation({
      execute: Promise.resolve(''),
      listWallets: async () => [],
      beforeIds: new Set(),
      pollMs: 1,
      timeoutMs: 60_000,
      sleep: noSleep,
    });
    expect(created).toBeNull();
  });

  it('rethrows the execute error when it fails and no wallet appears', async () => {
    await expect(
      awaitWalletCreation({
        execute: Promise.reject(new Error('Circle challenge did not complete (status: FAILED).')),
        listWallets: async () => [],
        beforeIds: new Set(),
        pollMs: 1,
        timeoutMs: 60_000,
        sleep: noSleep,
      }),
    ).rejects.toThrow('Circle challenge did not complete');
  });

  it('still returns the wallet when the execute fails but the wallet was created anyway', async () => {
    const created = await awaitWalletCreation({
      execute: Promise.reject(new Error('Network error')),
      listWallets: async () => [wallet('new-id')],
      beforeIds: new Set(),
      pollMs: 1,
      timeoutMs: 60_000,
      sleep: noSleep,
    });
    expect(created?.id).toBe('new-id');
  });

  it('throws a plain could-not-be-confirmed error at the cap instead of spinning forever', async () => {
    await expect(
      awaitWalletCreation({
        execute: new Promise<string>(() => {}),
        listWallets: async () => [],
        beforeIds: new Set(),
        pollMs: 1,
        timeoutMs: 0,
        sleep: noSleep,
      }),
    ).rejects.toThrow('could not be confirmed');
  });

  it('a failed poll is not a verdict — keeps waiting until the cap', async () => {
    const never = new Promise<string>(() => {});
    const lists: (CircleWallet[] | Error)[] = [new Error('offline'), [wallet('new-id')]];
    const listWallets = jest.fn(async () => {
      const next = lists.shift();
      if (next instanceof Error) throw next;
      return next ?? [];
    });
    const created = await awaitWalletCreation({
      execute: never,
      listWallets,
      beforeIds: new Set(),
      pollMs: 1,
      timeoutMs: 60_000,
      sleep: noSleep,
    });
    expect(created?.id).toBe('new-id');
  });
});

describe('isCircleChallengeInProgressError (2026-11-30 — PIN setup falsely reported failure)', () => {
  it('matches the IN_PROGRESS execute error from both challenge variants', () => {
    expect(
      isCircleChallengeInProgressError(
        new Error('Circle challenge did not complete (status: IN_PROGRESS). No transaction was sent.'),
      ),
    ).toBe(true);
    expect(
      isCircleChallengeInProgressError(
        new Error('Circle challenge did not complete (status: IN_PROGRESS). Nothing was signed.'),
      ),
    ).toBe(true);
  });

  it('does not match FAILED or other errors', () => {
    expect(
      isCircleChallengeInProgressError(
        new Error('Circle challenge did not complete (status: FAILED). No transaction was sent.'),
      ),
    ).toBe(false);
    expect(isCircleChallengeInProgressError(new Error('Network error'))).toBe(false);
    expect(isCircleChallengeInProgressError(null)).toBe(false);
    expect(isCircleChallengeInProgressError(undefined)).toBe(false);
  });
});

describe('awaitWalletCreation — IN_PROGRESS is not a verdict (2026-11-30)', () => {
  const wallet = (id: string): CircleWallet => ({
    id,
    address: '0x3837340b6a0f85fab1ed8a9987e09944330c053e',
    blockchain: CIRCLE_ARC_MAINNET,
    state: 'LIVE',
    accountType: 'SCA',
  });
  const noSleep = () => Promise.resolve();

  it('keeps polling when the execute rejects IN_PROGRESS and the wallet appears', async () => {
    const lists: CircleWallet[][] = [[], [wallet('new-id')]];
    const listWallets = jest.fn(async () => lists.shift() ?? []);
    const created = await awaitWalletCreation({
      execute: Promise.reject(
        new Error('Circle challenge did not complete (status: IN_PROGRESS). No transaction was sent.'),
      ),
      listWallets,
      beforeIds: new Set(),
      pollMs: 1,
      timeoutMs: 60_000,
      sleep: noSleep,
    });
    expect(created?.id).toBe('new-id');
    expect(listWallets).toHaveBeenCalledTimes(2);
  });

  it('caps with could-not-be-confirmed when IN_PROGRESS and no wallet ever appears', async () => {
    await expect(
      awaitWalletCreation({
        execute: Promise.reject(
          new Error('Circle challenge did not complete (status: IN_PROGRESS). No transaction was sent.'),
        ),
        listWallets: async () => [],
        beforeIds: new Set(),
        pollMs: 1,
        timeoutMs: 0,
        sleep: noSleep,
      }),
    ).rejects.toThrow('could not be confirmed');
  });
});

describe('awaitNewWallet (2026-11-30 — first wallet lags ~45s behind PIN setup)', () => {
  const wallet = (id: string): CircleWallet => ({
    id,
    address: '0x3837340b6a0f85fab1ed8a9987e09944330c053e',
    blockchain: CIRCLE_ARC_MAINNET,
    state: 'LIVE',
    accountType: 'SCA',
  });
  const noSleep = () => Promise.resolve();

  it('returns the wallet as soon as it appears', async () => {
    const lists: CircleWallet[][] = [[], [wallet('new-id')]];
    const listWallets = jest.fn(async () => lists.shift() ?? []);
    const created = await awaitNewWallet({
      listWallets,
      beforeIds: new Set(),
      pollMs: 1,
      timeoutMs: 60_000,
      sleep: noSleep,
    });
    expect(created?.id).toBe('new-id');
    expect(listWallets).toHaveBeenCalledTimes(2);
  });

  it('ignores wallets that already existed before the challenge', async () => {
    const old = wallet('old-id');
    const lists: CircleWallet[][] = [[old], [old, wallet('new-id')]];
    const listWallets = jest.fn(async () => lists.shift() ?? []);
    const created = await awaitNewWallet({
      listWallets,
      beforeIds: new Set(['old-id']),
      pollMs: 1,
      timeoutMs: 60_000,
      sleep: noSleep,
    });
    expect(created?.id).toBe('new-id');
  });

  it('returns null at the cap instead of throwing', async () => {
    const created = await awaitNewWallet({
      listWallets: async () => [],
      beforeIds: new Set(),
      pollMs: 1,
      timeoutMs: 0,
      sleep: noSleep,
    });
    expect(created).toBeNull();
  });

  it('a failed poll is not a verdict — keeps waiting until the cap', async () => {
    const lists: (CircleWallet[] | Error)[] = [new Error('offline'), [wallet('new-id')]];
    const listWallets = jest.fn(async () => {
      const next = lists.shift();
      if (next instanceof Error) throw next;
      return next ?? [];
    });
    const created = await awaitNewWallet({
      listWallets,
      beforeIds: new Set(),
      pollMs: 1,
      timeoutMs: 60_000,
      sleep: noSleep,
    });
    expect(created?.id).toBe('new-id');
  });
});

describe('dismissCircleChallengeUi (2026-11-30 — stuck Circle iframe)', () => {
  const realDocument = (globalThis as { document?: unknown }).document;

  afterEach(() => {
    if (realDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = realDocument;
    }
  });

  it('removes the sdkIframe when present', () => {
    const remove = jest.fn();
    (globalThis as { document?: unknown }).document = {
      getElementById: jest.fn(() => ({ remove })),
    };
    dismissCircleChallengeUi();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('does nothing when there is no iframe and no document', () => {
    (globalThis as { document?: unknown }).document = {
      getElementById: jest.fn(() => null),
    };
    expect(() => dismissCircleChallengeUi()).not.toThrow();
    delete (globalThis as { document?: unknown }).document;
    expect(() => dismissCircleChallengeUi()).not.toThrow();
  });

  it('the native stub is a no-op', () => {
    expect(() => dismissCircleChallengeUiStub()).not.toThrow();
    expect(dismissCircleChallengeUiStub()).toBeUndefined();
  });
});
