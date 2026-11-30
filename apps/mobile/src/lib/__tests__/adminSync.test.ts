/**
 * adminSync tests — live-polling sync payload, effective fees, maintenance,
 * token registry, and the admin-controlled testnet/mainnet mode switch.
 *
 * The wallet polls GET /api/sync (live polling, not push) and re-applies
 * state only when the server version changes. These tests cover the pure
 * parsing/decision layer; the AppContext polling loop itself is exercised
 * by the retest steps in the report (admin edit -> app).
 */
import { CHAINS } from '../chains';
import { mergeAdminChains, type AdminChainRow } from '../adminChains';
import {
  clearAdminSyncCache,
  resolveModeChange,
  fetchAdminSync,
  filterChainsByMode,
  findRegistryToken,
  isVersionBelow,
  loadLastGoodSync,
  maintenanceBlocksApp,
  maintenanceBlocksSigning,
  parseAdminSync,
  parseHistorySettings,
  parseRpcNodes,
  pickChainForMode,
  resolveEffectiveFees,
  visibleAnnouncements,
  MAINTENANCE_OFF,
  DEFAULT_HISTORY_SETTINGS,
  type AdminSyncData,
} from '../adminSync';

function chainRow(over: Partial<AdminChainRow> = {}): AdminChainRow {
  return {
    id: 'arc',
    name: 'Arc Testnet',
    chain_id: 5042002,
    rpc_urls: 'https://rpc.testnet.arc.io',
    explorer_url: 'https://explorer.testnet.arc.io',
    native_token: 'USDC',
    native_decimals: 6,
    stablecoin: 'USDC',
    stablecoin_address: '0x3600000000000000000000000000000000000000',
    stablecoin_decimals: 6,
    gas_token: 'USDC',
    dex_router: '0xfA845604F52843a7b5cfA4030120c6238741F420',
    vault_address: null,
    status: 'live',
    is_default: 1,
    is_testnet: 1,
    active: 1,
    paired_chain_id: 'arc-mainnet',
    ...over,
  };
}

function arcMainnetRow(): AdminChainRow {
  return chainRow({
    id: 'arc-mainnet',
    name: 'Arc Mainnet',
    chain_id: 5042,
    rpc_urls: 'https://rpc.mainnet.arc.io',
    explorer_url: 'https://explorer.arc.io',
    status: 'live',
    is_default: 0,
    is_testnet: 0,
    active: 1,
    paired_chain_id: 'arc',
    dex_router: '0x53BF6B0684Ec7eF91e1387Da3D1a1769bC5A6F77',
  });
}

function syncBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 7,
    chains: [chainRow(), arcMainnetRow()],
    deletedIds: [],
    fees: {
      autoSellFeePct: 2, minLockUsd: 25, maxLockUsd: 50000, defaultPenaltyPct: 7,
      twapMinutes: 30, trailingStopOptions: 'Off, 10%, 20%', defaultSlippagePct: 1,
      penaltyDestination: 'treasury',
    },
    feeVersion: 3,
    announcements: [
      { id: 1, title: 'Hello', message: 'All users', audience: 'all', expires_at: null, created_at: '2026-11-27' },
      { id: 2, title: 'Arc only', message: 'Arc users', audience: 'arc', expires_at: null, created_at: '2026-11-27' },
    ],
    config: {
      version: 'v2',
      payload: {
        minAppVersion: '2.0.0', forceUpgrade: false,
        flags: { bullLockAutoSell: true, trailingStop: false, yieldWhileLocked: false, groupLocks: false },
      },
      signature: 'sig', signatureValid: true, publishedAt: '2026-11-27',
    },
    tokens: [
      { id: 1, symbol: 'USDC', chain_id: 'arc', address: '0x3600000000000000000000000000000000000000', decimals: 6, verified: 1, featured: 0 },
    ],
    maintenance: { enabled: false, message: '', scope: 'wallet', updatedAt: null },
    networkMode: null,
    ...over,
  };
}

describe('parseAdminSync', () => {
  it('parses a full /api/sync payload', () => {
    const data = parseAdminSync(syncBody());
    expect(data?.version).toBe(7);
    expect(data?.chains).toHaveLength(2);
    expect(data?.deletedIds).toEqual([]);
    expect(data?.fees?.autoSellFeePct).toBe(2);
    expect(data?.feeVersion).toBe(3);
    expect(data?.announcements).toHaveLength(2);
    expect(data?.config?.version).toBe('v2');
    expect(data?.config?.flags.trailingStop).toBe(false);
    expect(data?.config?.signatureValid).toBe(true);
    expect(data?.tokens).toHaveLength(1);
    expect(data?.maintenance).toEqual(MAINTENANCE_OFF);
    expect(data?.networkMode).toBeNull();
  });

  it('parses networkMode testnet/mainnet, and null when never set', () => {
    expect(parseAdminSync(syncBody({ networkMode: 'mainnet' }))?.networkMode).toBe('mainnet');
    expect(parseAdminSync(syncBody({ networkMode: 'testnet' }))?.networkMode).toBe('testnet');
    expect(parseAdminSync(syncBody({ networkMode: 'bogus' }))?.networkMode).toBeNull();
  });

  it('parses the Circle Products switches from /api/sync (nested object, flat fallback, defaults)', () => {
    // Absent entirely: the new four + social login ON, USYC yield + ARC OFF.
    const absent = parseAdminSync(syncBody());
    expect(absent?.circleProducts).toEqual({
      gateway: true,
      bridge: true,
      eurc: true,
      cirbtc: true,
      usycYield: false,
      arc: false,
      socialLogin: true,
    });
    const nested = parseAdminSync(syncBody({ circleProducts: { gateway: false, eurc: false } }));
    expect(nested?.circleProducts.gateway).toBe(false);
    expect(nested?.circleProducts.eurc).toBe(false);
    expect(nested?.circleProducts.bridge).toBe(true);
    const flat = parseAdminSync(syncBody({ circleProductsGateway: false, circleProductsBridge: false }));
    expect(flat?.circleProducts.gateway).toBe(false);
    expect(flat?.circleProducts.bridge).toBe(false);
    const gates = parseAdminSync(syncBody({ circleUsycYieldEnabled: true, circleArcEnabled: true }));
    expect(gates?.circleProducts.usycYield).toBe(true);
    expect(gates?.circleProducts.arc).toBe(true);
  });

  it('maps a registry token logo_url to logoUrl (null when the row has none)', () => {
    const withLogo = parseAdminSync(syncBody({
      tokens: [
        { id: 2, symbol: 'STELIX', chain_id: 'arc', address: '0x1111111111111111111111111111111111111111', decimals: 18, verified: 1, featured: 0, logo_url: 'https://stelix-admin.pages.dev/api/logo/l0123456789abcdef01234567' },
        { id: 1, symbol: 'USDC', chain_id: 'arc', address: '0x3600000000000000000000000000000000000000', decimals: 6, verified: 1, featured: 0 },
      ],
    }));
    expect(withLogo?.tokens).toHaveLength(2);
    expect(findRegistryToken(withLogo?.tokens ?? [], 'arc', '0x1111111111111111111111111111111111111111')?.logoUrl).toBe(
      'https://stelix-admin.pages.dev/api/logo/l0123456789abcdef01234567',
    );
    expect(findRegistryToken(withLogo?.tokens ?? [], 'arc', '0x3600000000000000000000000000000000000000')?.logoUrl).toBeNull();
  });

  it('maps a registry token sort_order to sortOrder (0 when the row has none)', () => {
    const data = parseAdminSync(syncBody({
      tokens: [
        { id: 2, symbol: 'STELIX', chain_id: 'arc', address: '0x1111111111111111111111111111111111111111', decimals: 18, verified: 1, featured: 0, sort_order: 2 },
        { id: 1, symbol: 'USDC', chain_id: 'arc', address: '0x3600000000000000000000000000000000000000', decimals: 6, verified: 1, featured: 0 },
      ],
    }));
    expect(findRegistryToken(data?.tokens ?? [], 'arc', '0x1111111111111111111111111111111111111111')?.sortOrder).toBe(2);
    expect(findRegistryToken(data?.tokens ?? [], 'arc', '0x3600000000000000000000000000000000000000')?.sortOrder).toBe(0);
  });

  it('returns null on a wrong shape, so the wallet keeps last-known state', () => {
    expect(parseAdminSync(null)).toBeNull();
    expect(parseAdminSync({})).toBeNull();
    expect(parseAdminSync({ version: 1, chains: 'nope' })).toBeNull();
    expect(parseAdminSync({ version: 'x', chains: [] })).toBeNull();
  });

  it('tolerates missing sections (fees/config/tokens/announcements)', () => {
    const data = parseAdminSync({ version: 1, chains: [] });
    expect(data?.fees).toBeNull();
    expect(data?.config).toBeNull();
    expect(data?.tokens).toEqual([]);
    expect(data?.announcements).toEqual([]);
    expect(data?.maintenance).toEqual(MAINTENANCE_OFF);
    expect(data?.networkMode).toBeNull();
  });
});

describe('History admin controls (parseHistorySettings)', () => {
  it('defaults to mode both, cache off, no endpoint when the fields are absent', () => {
    expect(parseAdminSync(syncBody())?.history).toEqual(DEFAULT_HISTORY_SETTINGS);
    expect(parseHistorySettings({})).toEqual(DEFAULT_HISTORY_SETTINGS);
    expect(parseHistorySettings(null)).toEqual(DEFAULT_HISTORY_SETTINGS);
  });

  it('parses all three fields from the top level when the admin serves them', () => {
    const data = parseAdminSync(
      syncBody({
        historyRpcEndpoint: 'https://rpc.example/history',
        historyCacheEnabled: true,
        historyMode: 'local',
      }),
    );
    expect(data?.history).toEqual({
      rpcEndpoint: 'https://rpc.example/history',
      cacheEnabled: true,
      mode: 'local',
    });
  });

  it('accepts a nested history record carrying the same field names', () => {
    expect(
      parseHistorySettings({
        history: { historyRpcEndpoint: 'https://rpc.example/x', historyCacheEnabled: 1, historyMode: 'onchain' },
      }),
    ).toEqual({ rpcEndpoint: 'https://rpc.example/x', cacheEnabled: true, mode: 'onchain' });
  });

  it('an unknown mode, a non-http endpoint, or a mistyped toggle falls back to the defaults', () => {
    expect(
      parseHistorySettings({
        historyRpcEndpoint: 'ftp://not-http',
        historyCacheEnabled: 'yes',
        historyMode: 'everything',
      }),
    ).toEqual(DEFAULT_HISTORY_SETTINGS);
  });
});

describe('ARC gate (parseCircleArcGate via /api/sync)', () => {
  const ARC_ADDR = '0x1111111111111111111111111111111111111111';

  it('defaults to OFF with no address when the fields are absent', () => {
    expect(parseAdminSync(syncBody())?.circleArc).toEqual({ enabled: false, address: null });
    expect(parseAdminSync({ version: 1, chains: [] })?.circleArc).toEqual({
      enabled: false,
      address: null,
    });
  });

  it('parses the flat circleArcEnabled / circleArcAddress fields', () => {
    const data = parseAdminSync(
      syncBody({ circleArcEnabled: true, circleArcAddress: ARC_ADDR }),
    );
    expect(data?.circleArc).toEqual({ enabled: true, address: ARC_ADDR });
  });

  it('accepts a nested circleArc record (persisted last-good payload)', () => {
    const data = parseAdminSync(
      syncBody({ circleArc: { enabled: true, address: ARC_ADDR } }),
    );
    expect(data?.circleArc).toEqual({ enabled: true, address: ARC_ADDR });
  });

  it('a malformed stored address is dropped, so ARC stays unlisted', () => {
    const data = parseAdminSync(
      syncBody({ circleArcEnabled: true, circleArcAddress: 'bogus' }),
    );
    expect(data?.circleArc).toEqual({ enabled: true, address: null });
  });
});

describe('USYC yield gate (parseCircleUsycYieldGate via /api/sync)', () => {
  it('defaults to OFF when the field is absent', () => {
    expect(parseAdminSync(syncBody())?.circleUsycYield).toEqual({ enabled: false });
    expect(parseAdminSync({ version: 1, chains: [] })?.circleUsycYield).toEqual({
      enabled: false,
    });
  });

  it('parses the flat circleUsycYieldEnabled field', () => {
    const data = parseAdminSync(syncBody({ circleUsycYieldEnabled: true }));
    expect(data?.circleUsycYield).toEqual({ enabled: true });
  });

  it('accepts a nested circleUsycYield record (persisted last-good payload)', () => {
    const data = parseAdminSync(syncBody({ circleUsycYield: { enabled: true } }));
    expect(data?.circleUsycYield).toEqual({ enabled: true });
  });

  it('a mistyped flag falls back to OFF instead of showing the section', () => {
    const data = parseAdminSync(syncBody({ circleUsycYieldEnabled: 'yes' }));
    expect(data?.circleUsycYield).toEqual({ enabled: false });
  });
});

describe('fetchAdminSync', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    clearAdminSyncCache();
  });

  it('fetches /api/sync and returns null (never throws) when the API is down', async () => {
    global.fetch = jest.fn(async () => {
      throw new Error('offline');
    });
    await expect(fetchAdminSync()).resolves.toBeNull();
    global.fetch = jest.fn(async () => new Response(JSON.stringify(syncBody()), { status: 200 }));
    const data: AdminSyncData | null = await fetchAdminSync();
    expect(data?.version).toBe(7);
    expect(data?.fees?.autoSellFeePct).toBe(2);
  });

  it('persists the full last-good sync payload; loadLastGoodSync returns it for the API-down path', async () => {
    global.fetch = jest.fn(async () => new Response(JSON.stringify(syncBody()), { status: 200 }));
    const data: AdminSyncData | null = await fetchAdminSync();
    expect(data?.version).toBe(7);
    const lastGood = await loadLastGoodSync();
    expect(lastGood?.version).toBe(7);
    expect(lastGood?.chains).toHaveLength(2);
    expect(lastGood?.fees?.autoSellFeePct).toBe(2);
    expect(lastGood?.tokens).toHaveLength(1);
    expect(lastGood?.announcements).toHaveLength(2);
    // The persisted payload is the parsed (camelCase) shape — the
    // re-parse must keep tokens AND the signed config, not drop them.
    expect(lastGood?.config?.version).toBe('v2');
    expect(lastGood?.config?.flags.trailingStop).toBe(false);
    expect(lastGood?.networkMode).toBeNull();
  });
});

describe('effective fees', () => {
  it('an edited admin fee appears after sync (source admin)', () => {
    const data = parseAdminSync(syncBody());
    const eff = resolveEffectiveFees(data?.fees ?? null, data?.feeVersion ?? null);
    expect(eff.source).toBe('admin');
    expect(eff.fees.autoSellFeePct).toBe(2);
    expect(eff.fees.minLockUsd).toBe(25);
    expect(eff.fees.defaultPenaltyPct).toBe(7);
    expect(eff.version).toBe(3);
  });

  it('no published fee config is an honest empty state (source default, never a silent override)', () => {
    const data = parseAdminSync(syncBody({ fees: null, feeVersion: null }));
    const eff = resolveEffectiveFees(data?.fees ?? null, data?.feeVersion ?? null);
    expect(eff.source).toBe('default');
    expect(eff.fees.autoSellFeePct).toBe(0);
    expect(eff.version).toBeNull();
  });

  it('new vault fields ride the sync: cooling-off, guardian delay and max price impact', () => {
    const data = parseAdminSync(syncBody({
      fees: {
        autoSellFeePct: 2, minLockUsd: 25, maxLockUsd: 50000, defaultPenaltyPct: 7,
        twapMinutes: 30, trailingStopOptions: 'Off, 10%, 20%', defaultSlippagePct: 1,
        penaltyDestination: 'treasury',
        breakCoolingOffHours: 12, guardianBreakDelayHours: 72, maxPriceImpactPct: 3,
      },
    }));
    const eff = resolveEffectiveFees(data?.fees ?? null, data?.feeVersion ?? null);
    expect(eff.fees.breakCoolingOffHours).toBe(12);
    expect(eff.fees.guardianBreakDelayHours).toBe(72);
    expect(eff.fees.maxPriceImpactPct).toBe(3);
  });

  it('an older published fee config without the new fields still parses, with the defaults', () => {
    const data = parseAdminSync(syncBody());
    const eff = resolveEffectiveFees(data?.fees ?? null, data?.feeVersion ?? null);
    expect(eff.fees.breakCoolingOffHours).toBe(24);
    expect(eff.fees.guardianBreakDelayHours).toBe(48);
    expect(eff.fees.maxPriceImpactPct).toBe(5);
  });
});

describe('announcements and token registry', () => {
  it('filters announcements by audience', () => {
    const data = parseAdminSync(syncBody());
    expect(visibleAnnouncements(data?.announcements ?? [], 'arc').map((a) => a.id)).toEqual([1, 2]);
    expect(visibleAnnouncements(data?.announcements ?? [], 'bnb').map((a) => a.id)).toEqual([1]);
  });

  it('finds a registered token case-insensitively; a removed token is not verified', () => {
    const data = parseAdminSync(syncBody());
    const found = findRegistryToken(data?.tokens ?? [], 'arc', '0X3600000000000000000000000000000000000000');
    expect(found?.symbol).toBe('USDC');
    expect(findRegistryToken(data?.tokens ?? [], 'arc', '0x0000000000000000000000000000000000000001')).toBeNull();
    const afterDelete = parseAdminSync(syncBody({ tokens: [] }));
    expect(findRegistryToken(afterDelete?.tokens ?? [], 'arc', '0x3600000000000000000000000000000000000000')).toBeNull();
  });
});

describe('maintenance mode', () => {
  it('blocks signing in either scope, and blocks the whole app only in scope all', () => {
    expect(maintenanceBlocksSigning(MAINTENANCE_OFF)).toBe(false);
    expect(maintenanceBlocksApp(MAINTENANCE_OFF)).toBe(false);
    const wallet = { enabled: true, message: 'Down', scope: 'wallet' as const, updatedAt: null };
    expect(maintenanceBlocksSigning(wallet)).toBe(true);
    expect(maintenanceBlocksApp(wallet)).toBe(false);
    const all = { enabled: true, message: 'Down', scope: 'all' as const, updatedAt: null };
    expect(maintenanceBlocksSigning(all)).toBe(true);
    expect(maintenanceBlocksApp(all)).toBe(true);
  });

  it('compares app versions for the force-upgrade flag', () => {
    expect(isVersionBelow('2.0.0', '2.0.0')).toBe(false);
    expect(isVersionBelow('1.9.9', '2.0.0')).toBe(true);
    expect(isVersionBelow('2.0.1', '2.0.0')).toBe(false);
  });
});

describe('network mode (admin testnet/mainnet switch)', () => {
  // Merged chains as the wallet sees them with the live admin rows:
  // the admin serves BOTH Arc variants (arc testnet + arc-mainnet)
  // plus the other testnets — the built-in registry is mainnet-only,
  // so every testnet here arrives as a remote row, exactly as in
  // production. Arc Testnet and Arc Mainnet are SEPARATE picker
  // entries (2026-11-27: individual switching, as before) — each
  // with its own id, chain id and RPC. The admin network_mode only
  // filters the list. The tests below pin that.
  function testnetRow(over: Partial<AdminChainRow>): AdminChainRow {
    return chainRow({
      id: 'bnb-testnet',
      name: 'BNB Testnet',
      chain_id: 97,
      rpc_urls: 'https://bsc-testnet-dataseed.bnbchain.org',
      explorer_url: 'https://testnet.bscscan.com',
      native_token: 'tBNB',
      native_decimals: 18,
      stablecoin: 'BUSD',
      stablecoin_address: '0x78867BbEeF44f2326bF8DDd1941a4439382EF2A7',
      stablecoin_decimals: 18,
      gas_token: 'tBNB',
      dex_router: null,
      vault_address: null,
      status: 'testnet',
      is_default: 0,
      is_testnet: 1,
      active: 1,
      paired_chain_id: 'bnb',
      ...over,
    });
  }
  const merged = mergeAdminChains(CHAINS, [
    chainRow(),
    arcMainnetRow(),
    testnetRow({}),
    testnetRow({ id: 'base-sepolia', name: 'Base Sepolia', chain_id: 84532, rpc_urls: 'https://sepolia.base.org', explorer_url: 'https://sepolia.basescan.org', native_token: 'ETH', stablecoin: 'USDC', stablecoin_address: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', stablecoin_decimals: 6, gas_token: 'ETH', paired_chain_id: 'base' }),
    testnetRow({ id: 'ethereum-sepolia', name: 'Ethereum Sepolia', chain_id: 11155111, rpc_urls: 'https://rpc.sepolia.org', explorer_url: 'https://sepolia.etherscan.io', native_token: 'ETH', stablecoin: 'USDC', stablecoin_address: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', stablecoin_decimals: 6, gas_token: 'ETH', paired_chain_id: 'ethereum' }),
    testnetRow({ id: 'polygon-amoy', name: 'Polygon Amoy', chain_id: 80002, rpc_urls: 'https://rpc-amoy.polygon.technology', explorer_url: 'https://amoy.polygonscan.com', native_token: 'POL', stablecoin: 'USDC', stablecoin_address: '0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582', stablecoin_decimals: 6, gas_token: 'POL', paired_chain_id: 'polygon' }),
    testnetRow({ id: 'plasma-testnet', name: 'Plasma Testnet', chain_id: 9746, rpc_urls: 'https://testnet-rpc.plasma.to', explorer_url: 'https://testnet.plasmascan.to', native_token: 'XPL', stablecoin: 'USDT', stablecoin_address: '', stablecoin_decimals: 6, gas_token: 'XPL', paired_chain_id: 'plasma', coming_soon: 1 }),
    testnetRow({ id: 'pi-testnet', name: 'Pi Testnet', chain_id: null, rpc_urls: 'https://api.testnet.minepi.com', explorer_url: 'https://blockexplorer.minepi.com', native_token: 'PI', native_decimals: 7, stablecoin: 'USDT', stablecoin_address: '', stablecoin_decimals: 7, gas_token: 'PI', paired_chain_id: 'pi', coming_soon: 1 }),
  ]);
  const arc = merged.find((c) => c.id === 'arc')!;
  const arcMainnet = merged.find((c) => c.id === 'arc-mainnet')!;

  it('both Arc variants are listed as separate entries with their own chain ids', () => {
    expect(merged.map((c) => c.id)).toContain('arc');
    expect(merged.map((c) => c.id)).toContain('arc-mainnet');
    expect(arc.chainId).toBe(5042002);
    expect(arc.testnet).toBe(true);
    expect(arcMainnet.chainId).toBe(5042);
    expect(arcMainnet.testnet).toBe(false);
  });

  it('testnet mode shows testnet chains only; mainnet mode shows mainnet chains only; null shows all with both Arc variants', () => {
    expect(filterChainsByMode(merged, 'testnet').map((c) => c.id)).toEqual([
      'arc', 'bnb-testnet', 'base-sepolia', 'ethereum-sepolia', 'polygon-amoy', 'plasma-testnet', 'pi-testnet',
    ]);
    expect(filterChainsByMode(merged, 'mainnet').map((c) => c.id)).toEqual([
      'arc-mainnet', 'bnb', 'base', 'ethereum', 'polygon', 'solana', 'plasma', 'pi',
    ]);
    expect(filterChainsByMode(merged, null).map((c) => c.id)).toEqual(
      merged.map((c) => c.id),
    );
  });

  it('admin flips to Mainnet: the wallet switches Arc testnet to Arc Mainnet (its pair)', () => {
    const next = pickChainForMode(merged, arc, 'mainnet');
    expect(next?.id).toBe('arc-mainnet');
    expect(next?.chainId).toBe(5042);
    const d = resolveModeChange({
      currentMode: 'testnet', nextMode: 'mainnet', transactionActive: false,
      chains: merged, currentChain: arc,
    });
    expect(d.deferred).toBe(false);
    expect(d.chain?.id).toBe('arc-mainnet');
    expect(d.chain?.chainId).toBe(5042);
    expect(d.notice).toBeNull();
  });

  it('admin flips back to Testnet: the wallet switches Arc Mainnet back to Arc testnet', () => {
    const d = resolveModeChange({
      currentMode: 'mainnet', nextMode: 'testnet', transactionActive: false,
      chains: merged, currentChain: arcMainnet,
    });
    expect(d.deferred).toBe(false);
    expect(d.chain?.id).toBe('arc');
    expect(d.chain?.chainId).toBe(5042002);
    expect(d.notice).toBeNull();
  });

  it('no switch is needed when the current chain already fits the new mode', () => {
    const d = resolveModeChange({
      currentMode: null, nextMode: 'mainnet', transactionActive: false,
      chains: merged, currentChain: merged.find((c) => c.id === 'bnb')!,
    });
    expect(d.deferred).toBe(false);
    expect(d.chain).toBeNull();
    expect(d.notice).toBeNull();
  });

  it('a coming-soon current chain never stays and never becomes the target of a mode flip', () => {
    // Plasma testnet is coming-soon: on a testnet flip the wallet must
    // move to a usable chain (Arc, the default) — not stay, not pick
    // its mainnet pair (wrong mode), and never pick another
    // coming-soon chain.
    const plasmaTestnet = merged.find((c) => c.id === 'plasma-testnet')!;
    expect(plasmaTestnet.comingSoon).toBe(true);
    const next = pickChainForMode(merged, plasmaTestnet, 'testnet');
    expect(next?.id).toBe('arc');
    expect(next?.comingSoon).not.toBe(true);
    // Same for Pi on mainnet: its pair is the Pi testnet (wrong mode),
    // so the flip lands on the first usable mainnet chain.
    const piChain = merged.find((c) => c.id === 'pi')!;
    expect(piChain.comingSoon).toBe(true);
    const nextMainnet = pickChainForMode(merged, piChain, 'mainnet');
    expect(nextMainnet).not.toBeNull();
    expect(nextMainnet?.comingSoon).not.toBe(true);
    expect(nextMainnet?.id).not.toBe('pi');
  });

  it('a mode flip mid-transaction is deferred, not applied', () => {
    const d = resolveModeChange({
      currentMode: 'testnet', nextMode: 'mainnet', transactionActive: true,
      chains: merged, currentChain: arc,
    });
    expect(d.deferred).toBe(true);
    expect(d.chain).toBeNull();
    expect(d.notice).toBeNull();
  });

  it('clearing the mode back to null keeps the user on Arc Mainnet (both variants are valid under "all")', () => {
    const d = resolveModeChange({
      currentMode: 'mainnet', nextMode: null, transactionActive: false,
      chains: merged, currentChain: arcMainnet,
    });
    expect(d.deferred).toBe(false);
    // 'arc-mainnet' is a picker entry in its own right: under null
    // mode ("all networks") it already fits, so no switch is needed.
    expect(d.chain).toBeNull();
    expect(d.notice).toBeNull();
  });

  it('same mode twice is a no-op', () => {
    const d = resolveModeChange({
      currentMode: 'testnet', nextMode: 'testnet', transactionActive: false,
      chains: merged, currentChain: arc,
    });
    expect(d).toEqual({ deferred: false, chain: null, notice: null });
  });
});

describe('parseRpcNodes', () => {
  it('keeps valid enabled nodes in the order served', () => {
    const nodes = parseRpcNodes({
      rpcNodes: [
        { chainId: 'bnb', url: 'https://node-a.example', label: 'Ankr', enabled: true, sortOrder: 0 },
        { chainId: 'bnb', url: 'https://node-b.example', label: null, enabled: true, sortOrder: 1 },
        { chainId: 'arc-mainnet', url: 'https://node-arc.example', label: null, enabled: true, sortOrder: 0 },
      ],
    });
    expect(nodes).toHaveLength(3);
    expect(nodes[0]).toEqual({ chainId: 'bnb', url: 'https://node-a.example', label: 'Ankr', enabled: true });
    expect(nodes[1].label).toBeNull();
  });

  it('drops disabled nodes and bad entries, and returns [] when the field is missing', () => {
    expect(
      parseRpcNodes({
        rpcNodes: [
          { chainId: 'bnb', url: 'https://off.example', label: null, enabled: false },
          { chainId: 'BNB', url: 'https://bad-chain.example', enabled: true },
          { chainId: 'bnb', url: 'not a url', enabled: true },
          { chainId: 'bnb', url: 'https://good.example', enabled: true },
          'junk',
        ],
      }),
    ).toEqual([{ chainId: 'bnb', url: 'https://good.example', label: null, enabled: true }]);
    expect(parseRpcNodes({})).toEqual([]);
    expect(parseRpcNodes(null)).toEqual([]);
  });

  it('parseAdminSync carries the nodes through (and defaults to [] on an older payload)', () => {
    expect(parseAdminSync(syncBody())?.rpcNodes).toEqual([]);
    const withNodes = parseAdminSync(
      syncBody({ rpcNodes: [{ chainId: 'bnb', url: 'https://node-a.example', label: null, enabled: true, sortOrder: 0 }] }),
    );
    expect(withNodes?.rpcNodes).toHaveLength(1);
    expect(withNodes?.rpcNodes[0].url).toBe('https://node-a.example');
  });
});
