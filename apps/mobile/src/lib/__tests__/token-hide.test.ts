/**
 * Hide tokens — registry-hidden filtering, discovery dedupe, and the
 * local Hide / Unhide round-trip.
 *
 * - A token the admin marked hidden must not appear in any wallet
 *   list: My Assets (mergeRegistryTokens + the fetchBalances choke
 *   point), Discover (applyDiscoverFilters), or search results
 *   (searchTokens). A hidden registry token must not reappear as a
 *   discovered row for the same address+chain — registry-hidden wins.
 * - Local Hide is per wallet+chain, display-only, and reversible:
 *   hideToken records the key + display metadata, unhideToken clears
 *   both, and setTokenVisibility OFF saves the metadata so the Hidden
 *   list in the import screen can offer Unhide.
 * - Functional resolution is untouched: resolvePoolToken still
 *   resolves a hidden STX (Pool / Add Liquidity are functions, not
 *   lists — they must keep working when the token is hidden).
 */
import {
  isRegistryTokenHidden,
  parseAdminSync,
  registryHiddenKeys,
  type AdminTokenEntry,
} from '../adminSync';
import {
  excludeRegistryHiddenTokens,
  mergeDiscoveredTokens,
  mergeRegistryTokens,
  type DiscoveredToken,
  type ImportedToken,
  type RegistryTokenInput,
} from '../balances';
import {
  applyDiscoverFilters,
  searchTokens,
  type DiscoverToken,
} from '../discover';
import {
  hideToken,
  isTokenHidden,
  loadHiddenTokenMetas,
  loadHiddenTokens,
  setTokenVisibility,
  unhideToken,
  type ToggleTokenDeps,
} from '../importToken';
import { resolvePoolToken } from '../pool';

const WALLET = '0xCca907AE079DB7638A4d2D3e82defaea5FBDF383';
const LIVE_STX = '0x430e57ed7487d606b2ABe1ca08aa3D6d62141ad9';
const OLD_STX = '0xC4d720e630d8aeC1F0718a1d30Ab0e5A802F74e7';
const USDC_ARC = '0x3600000000000000000000000000000000000000';

const registryRow = (
  over: Partial<RegistryTokenInput> & { address: string; symbol: string },
): RegistryTokenInput => ({
  chainId: 'arc-mainnet',
  decimals: 18,
  logoUrl: null,
  verified: true,
  sortOrder: 0,
  ...over,
});

const adminRow = (
  over: Partial<AdminTokenEntry> & { address: string; symbol: string },
): AdminTokenEntry => ({
  id: 1,
  chainId: 'arc-mainnet',
  decimals: 18,
  verified: true,
  featured: false,
  logoUrl: null,
  sortOrder: 0,
  hidden: false,
  ...over,
});

describe('registry hidden flag (parseAdminSync)', () => {
  const syncBody = (tokens: unknown[]) => ({ version: 1, chains: [], tokens });

  it('parses hidden: 1 / true as hidden, and defaults to visible', () => {
    const data = parseAdminSync(
      syncBody([
        { id: 1, symbol: 'STX', chain_id: 'arc-mainnet', address: LIVE_STX, decimals: 18, verified: 1, featured: 0, hidden: 1 },
        { id: 2, symbol: 'OLD', chain_id: 'arc-mainnet', address: OLD_STX, decimals: 18, verified: 0, featured: 0, hidden: true },
        { id: 3, symbol: 'USDC', chain_id: 'arc-mainnet', address: USDC_ARC, decimals: 6, verified: 1, featured: 0 },
      ]),
    );
    expect(data?.tokens).toHaveLength(3);
    expect(data?.tokens[0].hidden).toBe(true);
    expect(data?.tokens[1].hidden).toBe(true);
    // No hidden field at all (older payload / worker before the flag
    // lands) parses as visible — the token stays shown.
    expect(data?.tokens[2].hidden).toBe(false);
  });

  it('keeps hidden through a persisted (camelCase) payload re-parse', () => {
    const first = parseAdminSync(
      syncBody([
        { id: 1, symbol: 'STX', chain_id: 'arc-mainnet', address: LIVE_STX, decimals: 18, verified: 1, featured: 0, hidden: 1 },
      ]),
    );
    const again = parseAdminSync(JSON.parse(JSON.stringify(first)) as unknown);
    expect(again?.tokens[0].hidden).toBe(true);
  });

  it('isRegistryTokenHidden / registryHiddenKeys match by chain+address', () => {
    const tokens = [
      adminRow({ address: LIVE_STX, symbol: 'STX', hidden: true }),
      adminRow({ id: 2, address: USDC_ARC, symbol: 'USDC', decimals: 6, hidden: false }),
    ];
    expect(isRegistryTokenHidden(tokens, 'arc-mainnet', LIVE_STX)).toBe(true);
    expect(isRegistryTokenHidden(tokens, 'arc-mainnet', LIVE_STX.toLowerCase())).toBe(true);
    expect(isRegistryTokenHidden(tokens, 'arc-mainnet', USDC_ARC)).toBe(false);
    expect(isRegistryTokenHidden(tokens, 'bnb', LIVE_STX)).toBe(false);
    expect(registryHiddenKeys(tokens)).toEqual(new Set([`arc-mainnet:${LIVE_STX.toLowerCase()}`]));
  });
});

describe('registry-hidden tokens excluded from asset lists', () => {
  it('mergeRegistryTokens skips hidden registry rows', () => {
    const merged = mergeRegistryTokens(
      [],
      [
        registryRow({ address: LIVE_STX, symbol: 'STX', sortOrder: 0, hidden: true }),
        registryRow({ address: USDC_ARC, symbol: 'USDC', decimals: 6, sortOrder: 1 }),
      ],
      'arc-mainnet',
    );
    expect(merged.map((t) => t.symbol)).toEqual(['USDC']);
  });

  it('mergeRegistryTokens drops an imported row for a hidden registry address', () => {
    const imported: ImportedToken[] = [
      { chainId: 'arc-mainnet', address: LIVE_STX, symbol: 'STX', name: 'Stelix', decimals: 18 },
    ];
    const merged = mergeRegistryTokens(
      imported,
      [registryRow({ address: LIVE_STX, symbol: 'STX', sortOrder: 0, hidden: true })],
      'arc-mainnet',
    );
    expect(merged).toEqual([]);
  });

  it('excludeRegistryHiddenTokens drops discovered rows for hidden registry addresses', () => {
    const discovered: DiscoveredToken[] = [
      { chainId: 'arc-mainnet', address: LIVE_STX, symbol: 'STX', name: 'Stelix', decimals: 18 },
      { chainId: 'arc-mainnet', address: OLD_STX, symbol: 'STX', name: 'Stelix', decimals: 18 },
    ];
    const registry = [registryRow({ address: LIVE_STX, symbol: 'STX', hidden: true })];
    // The discovered merge itself dedupes by address; the hidden
    // filter then drops the registry-hidden row, the other stays.
    const merged = mergeDiscoveredTokens([], discovered, 'arc-mainnet');
    expect(merged).toHaveLength(2);
    const visible = excludeRegistryHiddenTokens(merged, registry);
    expect(visible.map((t) => t.address)).toEqual([OLD_STX]);
  });
});

describe('Discover / search honour hidden tokens', () => {
  const discoverRow = (address: string, symbol: string): DiscoverToken => ({
    symbol,
    name: symbol,
    chainId: 'arc-mainnet',
    address,
    pairAddress: null,
    priceUsd: 0.1,
    change24h: null,
    change1h: null,
    marketCap: null,
    marketCapSource: null,
    fdvUsd: null,
    liquidityUsd: null,
    volume24h: null,
    txns24h: null,
    dexId: null,
    url: null,
    pairCreatedAt: null,
    iconUrl: null,
  });

  it('applyDiscoverFilters drops hidden keys, keeps everything else', () => {
    const tokens = [discoverRow(LIVE_STX, 'STX'), discoverRow(OLD_STX, 'STX')];
    const hidden = new Set([`arc-mainnet:${LIVE_STX.toLowerCase()}`]);
    const out = applyDiscoverFilters(tokens, { hiddenKeys: hidden });
    expect(out.map((t) => t.address)).toEqual([OLD_STX]);
    expect(applyDiscoverFilters(tokens, {})).toHaveLength(2);
  });

  it('searchTokens drops hidden results (mocked network)', async () => {
    const realFetch = global.fetch;
    (global as { fetch?: unknown }).fetch = jest.fn(async () =>
      new Response(
        JSON.stringify({
          pairs: [
            { chainId: 'arc', dexId: 'a', baseToken: { symbol: 'STX', name: 'Stelix', address: LIVE_STX }, priceUsd: '0.10' },
            { chainId: 'arc', dexId: 'a', baseToken: { symbol: 'OLD', name: 'Old Stelix', address: OLD_STX }, priceUsd: '0.01' },
          ],
        }),
        { status: 200 },
      ),
    );
    try {
      const hidden = new Set([`arc-mainnet:${LIVE_STX.toLowerCase()}`]);
      const res = await searchTokens('stx', 20, hidden);
      expect(res.tokens.map((t) => t.address)).toEqual([OLD_STX]);
      const all = await searchTokens('stx');
      expect(all.tokens).toHaveLength(2);
    } finally {
      (global as { fetch?: unknown }).fetch = realFetch;
    }
  });
});

describe('local Hide / Unhide round-trip (per wallet+chain)', () => {
  it('hide then unhide clears the key and its saved metadata', async () => {
    expect(await loadHiddenTokens(WALLET)).toEqual(new Set());
    await hideToken('arc-mainnet', OLD_STX, WALLET, {
      chainId: 'arc-mainnet',
      address: OLD_STX,
      symbol: 'STX',
      name: 'Stelix',
      decimals: 18,
      logoUrl: null,
    });
    const hidden = await loadHiddenTokens(WALLET);
    expect(isTokenHidden(hidden, 'arc-mainnet', OLD_STX)).toBe(true);
    expect(isTokenHidden(hidden, 'arc-mainnet', OLD_STX.toLowerCase())).toBe(true);
    // Another chain is untouched.
    expect(isTokenHidden(hidden, 'bnb', OLD_STX)).toBe(false);
    const metas = await loadHiddenTokenMetas(WALLET);
    expect(metas).toHaveLength(1);
    expect(metas[0].symbol).toBe('STX');
    expect(metas[0].decimals).toBe(18);
    await unhideToken('arc-mainnet', OLD_STX, WALLET);
    expect(await loadHiddenTokens(WALLET)).toEqual(new Set());
    expect(await loadHiddenTokenMetas(WALLET)).toEqual([]);
  });

  it('setTokenVisibility OFF saves metadata, ON clears the hidden record', async () => {
    const add = jest.fn().mockResolvedValue([]);
    const remove = jest.fn().mockResolvedValue([]);
    const deps: ToggleTokenDeps = { addImportedToken: add, removeImportedToken: remove };
    const token: ImportedToken = {
      chainId: 'arc-mainnet',
      address: OLD_STX,
      symbol: 'STX',
      name: 'Stelix',
      decimals: 18,
    };
    await setTokenVisibility({
      chainId: 'arc-mainnet',
      address: OLD_STX,
      token,
      visible: false,
      ownerAddress: WALLET,
      deps,
    });
    expect(remove).toHaveBeenCalledWith('arc-mainnet', OLD_STX, WALLET);
    expect(isTokenHidden(await loadHiddenTokens(WALLET), 'arc-mainnet', OLD_STX)).toBe(true);
    expect((await loadHiddenTokenMetas(WALLET)).map((m) => m.address)).toEqual([OLD_STX]);
    await setTokenVisibility({
      chainId: 'arc-mainnet',
      address: OLD_STX,
      token,
      visible: true,
      ownerAddress: WALLET,
      deps,
    });
    expect(add).toHaveBeenCalledWith(token, WALLET);
    expect(await loadHiddenTokens(WALLET)).toEqual(new Set());
    expect(await loadHiddenTokenMetas(WALLET)).toEqual([]);
  });
});

describe('functional resolution is untouched by hiding', () => {
  it('resolvePoolToken still resolves a hidden STX', () => {
    const registry = [adminRow({ address: LIVE_STX, symbol: 'STX', hidden: true })];
    const pool = resolvePoolToken(registry);
    expect(pool).not.toBeNull();
    expect(pool?.address).toBe(LIVE_STX);
    expect(pool?.symbol).toBe('STX');
  });

  it('resolvePoolToken still returns null when no STX is registered', () => {
    expect(resolvePoolToken([])).toBeNull();
  });
});
