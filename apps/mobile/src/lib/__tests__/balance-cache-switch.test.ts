/**
 * Burned-token display + instant chain switch (2026-11-29).
 *
 * Fix 7 — old STX still showing after the burn: the old STX
 * (0xC4d7…) was auto-discovered while it held 1,000,000 and persisted
 * as a `discovered` import; after the burn its on-chain balance is 0,
 * but fetchBalances still listed every persisted import (0-balance
 * rows are listed by design) and never pruned a discovered row whose
 * balance hit zero. dropZeroBalanceDiscoveredRows drops exactly those
 * rows — pinned stables, registry rows, hand-imported tokens and the
 * native asset still show at $0.00 — and the pruned addresses are
 * removed from the persisted imported list so the token cannot return.
 *
 * Fix 11 — instant assets on chain switch: the per-wallet+chain cache
 * existed, but (a) cached rows were only applied in the chain-change
 * effect, one paint after the switch, (b) the cache-write effect
 * re-ran on the switch with the PREVIOUS chain's rows still in state
 * and filed them under the NEW chain's key, and (c) a slow refresh
 * for the old chain resolving after the switch overwrote the new
 * chain's rows (and then poisoned its cache). setChain now applies
 * the cached rows synchronously in the tap handler, the cache write
 * is guarded by rowsBelongToChain, and stale refreshes are dropped.
 * Jest here is node-only for pure logic, so the wiring is pinned by
 * source checks following the appshell / keyboard-ux pattern.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  balanceCacheKey,
  dropTokensFromBalances,
  dropZeroBalanceDiscoveredRows,
  instantTokensForChain,
  loadBalanceCache,
  persistedBalanceCacheKey,
  pruneZeroBalanceDiscoveredImports,
  rowsBelongToChain,
  saveBalanceCache,
  type ImportedToken,
  type TokenBalance,
} from '../balances';
import { kvSet } from '../storage';

const MOBILE = path.resolve(__dirname, '..', '..', '..');
function src(rel: string): string {
  return fs.readFileSync(path.join(MOBILE, rel), 'utf8');
}

const WALLET = '0xCca907AE079DB7638A4d2D3e82defaea5FBDF383';
const OLD_STX = '0xC4d720e630d8aeC1F0718a1d30Ab0e5A802F74e7';
const LIVE_STX = '0x430e57ed7487d606b2ABe1ca08aa3D6d62141ad9';
const USDT_BNB = '0x55d398326f99059fF775485246999027B3197955';
const USDC_BNB = '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d';

function imported(over: Partial<ImportedToken> & { address: string; symbol: string }): ImportedToken {
  return { chainId: 'arc-mainnet', name: over.symbol, decimals: 18, ...over };
}

function row(over: Partial<TokenBalance> & { symbol: string; address: string }): TokenBalance {
  return {
    name: over.symbol,
    chainId: 'arc-mainnet',
    decimals: 18,
    balance: 0,
    balanceRaw: '0',
    locked: 0,
    priceUsd: null,
    price: null,
    change24h: null,
    priceSource: 'unavailable',
    priceUpdatedAt: null,
    isSpam: false,
    ...over,
  };
}

describe('dropZeroBalanceDiscoveredRows (fix 7 — burned token vanishes)', () => {
  it('drops the burned old STX: discovered row, balance now 0', () => {
    const tokens = [
      row({ symbol: 'USDC', address: '', balance: 1.19, balanceRaw: '1190000000000000000' }),
      row({ symbol: 'STX', address: OLD_STX, balance: 0, balanceRaw: '0' }),
      row({ symbol: 'STX', address: LIVE_STX, balance: 1_000_000_000, balanceRaw: '1000000000000000000000000000' }),
    ];
    const imports = [
      imported({ address: OLD_STX, symbol: 'STX', discovered: true }),
      imported({ address: LIVE_STX, symbol: 'STX', discovered: true }),
    ];
    const { kept, dropped } = dropZeroBalanceDiscoveredRows(tokens, imports);
    expect(kept.map((t) => t.address)).toEqual(['', LIVE_STX]);
    expect(dropped.map((t) => t.address)).toEqual([OLD_STX]);
  });

  it('keeps pinned stables at $0.00: USDT / USDC are never discovered rows', () => {
    const tokens = [
      row({ symbol: 'USDT', address: USDT_BNB, chainId: 'bnb', balance: 0, balanceRaw: '0' }),
      row({ symbol: 'USDC', address: USDC_BNB, chainId: 'bnb', balance: 0, balanceRaw: '0' }),
      row({ symbol: 'BNB', address: '', chainId: 'bnb', balance: 0, balanceRaw: '0' }),
    ];
    const { kept, dropped } = dropZeroBalanceDiscoveredRows(tokens, []);
    expect(kept).toHaveLength(3);
    expect(dropped).toHaveLength(0);
  });

  it('keeps a zero-balance registry row and a zero-balance hand-imported token', () => {
    const tokens = [
      row({ symbol: 'STX', address: LIVE_STX, balance: 0, balanceRaw: '0' }),
      row({ symbol: 'MINE', address: '0x1111111111111111111111111111111111111111', balance: 0, balanceRaw: '0' }),
    ];
    const imports = [
      imported({ address: LIVE_STX, symbol: 'STX' }), // registry row: no discovered flag
      imported({ address: '0x1111111111111111111111111111111111111111', symbol: 'MINE' }), // hand-imported
    ];
    const { kept, dropped } = dropZeroBalanceDiscoveredRows(tokens, imports);
    expect(kept).toHaveLength(2);
    expect(dropped).toHaveLength(0);
  });

  it('keeps a discovered row that still holds a balance, and matches addresses case-insensitively', () => {
    const tokens = [
      row({ symbol: 'STX', address: LIVE_STX.toLowerCase(), balance: 5, balanceRaw: '5000000000000000000' }),
      row({ symbol: 'OLD', address: OLD_STX.toUpperCase(), balance: 0, balanceRaw: '0' }),
    ];
    const imports = [
      imported({ address: LIVE_STX, symbol: 'STX', discovered: true }),
      imported({ address: OLD_STX.toLowerCase(), symbol: 'OLD', discovered: true }),
    ];
    const { kept, dropped } = dropZeroBalanceDiscoveredRows(tokens, imports);
    expect(kept.map((t) => t.symbol)).toEqual(['STX']);
    expect(dropped.map((t) => t.symbol)).toEqual(['OLD']);
  });

  it('does not drop a row whose balance was never read (balanceRaw is not exactly 0)', () => {
    const tokens = [row({ symbol: 'STX', address: OLD_STX, balance: 0, balanceRaw: '1' })];
    const imports = [imported({ address: OLD_STX, symbol: 'STX', discovered: true })];
    const { kept, dropped } = dropZeroBalanceDiscoveredRows(tokens, imports);
    expect(kept).toHaveLength(1);
    expect(dropped).toHaveLength(0);
  });
});

describe('pruneZeroBalanceDiscoveredImports (fix 7 — burned token cannot return)', () => {
  it('removes only the zeroed discovered row from the persisted list', () => {
    const list = [
      imported({ address: OLD_STX, symbol: 'STX', discovered: true }),
      imported({ address: LIVE_STX, symbol: 'STX', discovered: true }),
      imported({ address: '0x1111111111111111111111111111111111111111', symbol: 'MINE' }),
    ];
    const pruned = pruneZeroBalanceDiscoveredImports(list, [{ chainId: 'arc-mainnet', address: OLD_STX }]);
    expect(pruned.map((t) => t.address)).toEqual([
      LIVE_STX,
      '0x1111111111111111111111111111111111111111',
    ]);
  });

  it('keeps a hand-imported row even at a zeroed address, and returns the same list when nothing is pruned', () => {
    const list = [imported({ address: OLD_STX, symbol: 'STX' })];
    expect(pruneZeroBalanceDiscoveredImports(list, [{ chainId: 'arc-mainnet', address: OLD_STX }])).toBe(list);
    expect(pruneZeroBalanceDiscoveredImports(list, [])).toBe(list);
  });

  it('only prunes the zeroed chain, not the same address on another chain', () => {
    const list = [
      imported({ address: OLD_STX, symbol: 'STX', discovered: true, chainId: 'arc-mainnet' }),
      imported({ address: OLD_STX, symbol: 'STX', discovered: true, chainId: 'bnb' }),
    ];
    const pruned = pruneZeroBalanceDiscoveredImports(list, [{ chainId: 'bnb', address: OLD_STX }]);
    expect(pruned).toHaveLength(1);
    expect(pruned[0].chainId).toBe('arc-mainnet');
  });
});

describe('balance cache keys + chain guard (fix 11 — instant switch)', () => {
  it('keys the cache per wallet + chain, wallet case-insensitive', () => {
    expect(balanceCacheKey(WALLET, 'arc-mainnet')).toBe(balanceCacheKey(WALLET.toLowerCase(), 'arc-mainnet'));
    expect(balanceCacheKey(WALLET, 'arc-mainnet')).not.toBe(balanceCacheKey(WALLET, 'bnb'));
    expect(balanceCacheKey(WALLET, 'arc-mainnet')).not.toBe(balanceCacheKey('0x1111111111111111111111111111111111111111', 'arc-mainnet'));
  });

  it('rowsBelongToChain rejects the previous chain’s rows, mixed rows, and empty lists', () => {
    const arc = row({ symbol: 'USDC', address: '' });
    const bnb = row({ symbol: 'BNB', address: '', chainId: 'bnb' });
    expect(rowsBelongToChain([arc], 'arc-mainnet')).toBe(true);
    expect(rowsBelongToChain([bnb], 'arc-mainnet')).toBe(false);
    expect(rowsBelongToChain([arc, bnb], 'arc-mainnet')).toBe(false);
    expect(rowsBelongToChain([], 'arc-mainnet')).toBe(false);
  });
});

describe('instantTokensForChain (fix 11 — cached rows render before the network resolves)', () => {
  it('returns the cached rows when they belong to the target chain', () => {
    const cached = [row({ symbol: 'USDC', address: '' })];
    expect(instantTokensForChain(cached, 'arc-mainnet')).toBe(cached);
  });

  it('returns null with no cache, an empty cache, or rows from another chain — the caller shows an empty list, never the wrong chain’s rows', () => {
    expect(instantTokensForChain(undefined, 'arc-mainnet')).toBeNull();
    expect(instantTokensForChain([], 'arc-mainnet')).toBeNull();
    const bnb = [row({ symbol: 'BNB', address: '', chainId: 'bnb' })];
    expect(instantTokensForChain(bnb, 'arc-mainnet')).toBeNull();
    expect(instantTokensForChain([row({ symbol: 'USDC', address: '' }), bnb[0]], 'arc-mainnet')).toBeNull();
  });
});

describe('dropTokensFromBalances (fix 7 — cache invalidation for a zeroed token)', () => {
  it('removes the burned old STX from a cached list, case-insensitively, and keeps the live STX + stables', () => {
    const cached = [
      row({ symbol: 'USDC', address: '' }),
      row({ symbol: 'STX', address: OLD_STX, balance: 0, balanceRaw: '0' }),
      row({ symbol: 'STX', address: LIVE_STX, balance: 1_000_000_000, balanceRaw: '1000000000000000000000000000' }),
    ];
    const pruned = dropTokensFromBalances(cached, [OLD_STX.toLowerCase()]);
    expect(pruned.map((t) => t.address)).toEqual(['', LIVE_STX]);
  });

  it('returns the same list reference when nothing is dropped, and never drops the native row', () => {
    const cached = [row({ symbol: 'USDC', address: '' })];
    expect(dropTokensFromBalances(cached, [OLD_STX])).toBe(cached);
    expect(dropTokensFromBalances(cached, [])).toBe(cached);
  });
});

describe('persisted balance cache (fix 11 — instant switch survives a restart)', () => {
  const persistWallet = (n: number) => `0x00000000000000000000000000000000000000${n.toString().padStart(2, '0')}`;

  it('round-trips one wallet+chain’s last-known rows', async () => {
    const wallet = persistWallet(1);
    const rows = [
      row({ symbol: 'USDC', address: '' }),
      row({ symbol: 'STX', address: LIVE_STX, balance: 5, balanceRaw: '5000000000000000000' }),
    ];
    await saveBalanceCache(wallet, 'arc-mainnet', rows);
    expect(await loadBalanceCache(wallet, 'arc-mainnet')).toEqual(rows);
  });

  it('misses on another chain, another wallet, and before anything is saved', async () => {
    const wallet = persistWallet(2);
    await saveBalanceCache(wallet, 'arc-mainnet', [row({ symbol: 'USDC', address: '' })]);
    expect(await loadBalanceCache(wallet, 'bnb')).toBeNull();
    expect(await loadBalanceCache(persistWallet(3), 'arc-mainnet')).toBeNull();
    expect(await loadBalanceCache(persistWallet(4), 'arc-mainnet')).toBeNull();
  });

  it('refuses to save rows that belong to another chain, and ignores corrupt or wrong-chain entries on load', async () => {
    const wallet = persistWallet(5);
    const bnbRows = [row({ symbol: 'BNB', address: '', chainId: 'bnb' })];
    await saveBalanceCache(wallet, 'arc-mainnet', bnbRows);
    expect(await loadBalanceCache(wallet, 'arc-mainnet')).toBeNull();
    await kvSet(persistedBalanceCacheKey(wallet, 'arc-mainnet'), 'not-json{');
    expect(await loadBalanceCache(wallet, 'arc-mainnet')).toBeNull();
    await kvSet(
      persistedBalanceCacheKey(wallet, 'arc-mainnet'),
      JSON.stringify({ version: 1, chainId: 'arc-mainnet', savedAt: 1, tokens: bnbRows }),
    );
    expect(await loadBalanceCache(wallet, 'arc-mainnet')).toBeNull();
    await kvSet(
      persistedBalanceCacheKey(wallet, 'arc-mainnet'),
      JSON.stringify({ version: 99, chainId: 'arc-mainnet', savedAt: 1, tokens: [] }),
    );
    expect(await loadBalanceCache(wallet, 'arc-mainnet')).toBeNull();
  });

  it('a saved cache pruned of the burned token loads without it', async () => {
    const wallet = persistWallet(6);
    const rows = [
      row({ symbol: 'USDC', address: '' }),
      row({ symbol: 'STX', address: OLD_STX, balance: 0, balanceRaw: '0' }),
    ];
    await saveBalanceCache(wallet, 'arc-mainnet', dropTokensFromBalances(rows, [OLD_STX]));
    expect((await loadBalanceCache(wallet, 'arc-mainnet'))?.map((t) => t.address)).toEqual(['']);
  });
});

describe('fetchBalances wiring (fix 7)', () => {
  it('applies the zero-balance drop and prunes the persisted imported list on refresh', () => {
    const text = src('src/lib/balances.ts');
    expect(text).toContain('dropZeroBalanceDiscoveredRows(erc20Live, importedList)');
    expect(text).toContain('pruneZeroBalanceDiscoveredImports(persisted, droppedErc20)');
    expect(text).toContain('saveImportedTokens(pruned, address)');
  });
});

describe('AppContext chain-switch wiring (fix 11)', () => {
  it('setChain applies the target chain’s cached rows synchronously, before changing chain state — and clears the list when there is no cache, instead of leaving the old chain’s rows on screen', () => {
    const text = src('src/store/AppContext.tsx');
    const setChain = text.slice(text.indexOf('const setChain = useCallback'));
    expect(setChain).toContain('balancesCacheRef.current.get(balanceCacheKey(addressRef.current, c.id))');
    expect(setChain).toContain('instantTokensForChain(cached, c.id)');
    expect(setChain).toContain('if (instant) setTokens(instant);');
    expect(setChain).toContain('else setTokens([]);');
    // The cached rows land before the chain state changes, so the
    // first paint after the tap already shows this chain's assets.
    expect(setChain.indexOf('if (instant) setTokens(instant);')).toBeLessThan(setChain.indexOf('setChainState(c);'));
  });

  it('the cache-write effect persists the fresh list to storage, so the instant cache survives a restart', () => {
    const text = src('src/store/AppContext.tsx');
    expect(text).toContain('void saveBalanceCache(address, tokens[0].chainId, tokens);');
  });

  it('the store hydrates the in-memory cache from storage when the wallet or chain list changes', () => {
    const text = src('src/store/AppContext.tsx');
    expect(text).toContain('loadBalanceCache(address, c.id)');
    expect(text).toContain('balancesCacheRef.current.set(key, cached)');
  });

  it('the chain-change effect also clears the list when there is no cached entry for the new chain', () => {
    const text = src('src/store/AppContext.tsx');
    const effect = text.slice(text.indexOf('const cached = balancesCacheRef.current.get(balanceCacheKey(address, chain.id));'));
    expect(effect).toContain('instantTokensForChain(cached, chain.id)');
    expect(effect).toContain('else setTokens([]);');
  });

  it('the cache-write effect only caches rows that belong to the current chain', () => {
    const text = src('src/store/AppContext.tsx');
    expect(text).toContain('rowsBelongToChain(tokens, chain.id)');
    expect(text).toContain('balanceCacheKey(address, tokens[0].chainId)');
    // The old unguarded write filed any rows under the current chain.
    expect(text).not.toContain('balancesCacheRef.current.set(`${address}:${chain.id}`, tokens)');
  });

  it('a stale refresh for the previous chain is dropped before it can overwrite the new chain’s assets', () => {
    const text = src('src/store/AppContext.tsx');
    const refresh = text.slice(text.indexOf('const refreshBalances = useCallback'));
    expect(refresh).toContain('if (chainRef.current.id !== chain.id || addressRef.current !== address) return;');
    expect(refresh.indexOf('if (chainRef.current.id !== chain.id')).toBeLessThan(refresh.indexOf('setTokens((prev)'));
  });

  it('the chain-change effect still reads the cache as the backstop for unlock / wallet switch', () => {
    const text = src('src/store/AppContext.tsx');
    expect(text).toContain('balancesCacheRef.current.get(balanceCacheKey(address, chain.id))');
  });
});
