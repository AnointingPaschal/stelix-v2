/**
 * LIVE Discover — a full DEX browser (DexScreener-style), no static list.
 *
 * Sources (all verified live from this VM on 2026-11-26):
 *   - GeckoTerminal trending pools (PER NETWORK):
 *       GET https://api.geckoterminal.com/api/v2/networks/<network>/trending_pools?page=N
 *     One call per usable network (see discoverNetworks) — the old
 *     global feed (networks/trending_pools) never surfaces Arc pools:
 *     Arc never cracks the global top 40, so Arc showed "0 tokens".
 *     Per-network trending fixes that. Drives Trending / Gainers (same
 *     live feed, different ranking — see sortDiscoverTokens) and is
 *     paged through fetchDiscoverPage for infinite scroll. FREE-TIER
 *     CAP: pages 1–10 only (page 11+ returns HTTP 401), 20 pools per
 *     page, so at most ~200 pools per network — never claim thousands.
 *   - GeckoTerminal new pools (per network):
 *       GET https://api.geckoterminal.com/api/v2/networks/<network>/new_pools?page=N
 *     Verified for bsc, eth, base, polygon_pos, solana AND arc (Arc uses
 *     Uniswap V4 on GeckoTerminal). Drives the New Pairs tab, also paged.
 *   - DexScreener search:
 *       GET https://api.dexscreener.com/latest/dex/search?q=<query>
 *     Drives search by symbol / name / contract address.
 *   - DexScreener token batch lookup (enrichment):
 *       GET https://api.dexscreener.com/latest/dex/tokens/<a1,a2,...>
 *     Up to 30 addresses per call, grouped per chain. Fills the token's
 *     full name, logo (info.imageUrl), market cap, price and pair age
 *     where the GeckoTerminal feed has none of those.
 *   - DexScreener token profiles (fallback for New):
 *       GET https://api.dexscreener.com/token-profiles/latest/v1
 *     New tokens with a profile + icon; enriched with the batch lookup.
 *   - DexScreener token boosts (fallback for Trending):
 *       GET https://api.dexscreener.com/token-boosts/top/v1
 *     Most-boosted tokens; enriched with the batch lookup.
 *   - CoinMarketCap public listing API (BSC Alpha tab only):
 *       GET https://api.coinmarketcap.com/data-api/v3/cryptocurrency/listing?tagSlugs=binance-alpha
 *     Verified live from this VM on 2026-11-28 (387 Alpha-tagged coins,
 *     page 2 returns a full 100 rows). No key needed. Binance's own
 *     Alpha endpoints and CoinGecko's `binance-alpha` category both 404,
 *     so CMC is the list source. The listing feed carries no per-row
 *     chain or contract address — Alpha rows use a stable `cmc:<id>`
 *     address, resolve their chain to BNB (the tab lists BNB-chain
 *     tokens), and a CoinMarketCap icon URL, and do not navigate to a
 *     token detail page.
 *     Prices, 24h change, market cap and volume are live from CMC.
 *     The tab is labelled "BSC Alpha" in the app; the CMC query tag
 *     stays `binance-alpha` — only the label changed.
 *
 * One row per TOKEN, never one per pool: dedupeDiscoverTokens keeps the
 * highest-liquidity pair per token (PONS on three DEXes is one row, with
 * the DEX noted). Logos come from the enrichment (DexScreener
 * info.imageUrl) and fall back to the existing TokenLogo resolver
 * (Trust Wallet -> DexScreener -> GeckoTerminal -> CoinGecko -> token
 * lists); the letter circle only appears when no source has a logo.
 *
 * Rate limits: GeckoTerminal free tier is 30 calls/min, DexScreener
 * 300/min. A page load makes 1 (single chain) or up to 7 (all usable
 * chains, one trending/new call per network) GeckoTerminal calls plus
 * one DexScreener batch call per chain present (usually 1-3). There is
 * no auto-refresh polling — the user refreshes manually — so a normal
 * session stays far under the limit. Scrolling deep through all 10
 * free-tier pages on All chains is the only heavy path (~70 calls);
 * the screen stops cleanly at page 10.
 *
 * Restored 2026-11-27: all chains active again. Results are still
 * filtered to USABLE_CHAINS (see lib/chains.ts) so a chain disabled
 * later (e.g. from admin) — or marked coming-soon — never appears,
 * even when an upstream feed returns it. See apps/mobile/SCOPE.md.
 *
 * No secrets, no keys. Pure helpers are unit-testable with an injected
 * fetch implementation.
 */
import { EVM_NATIVE_RPC_DECIMALS, getChain, getChainDisplayName, isChainActive, USABLE_CHAINS, type ChainConfig } from './chains';
import { normalizeChainId } from './tokenLogos';
import type { TokenMarketData } from './prices';
import { fetchTokenMarketData, wrappedNativeAddress } from './prices';

export interface DiscoverToken {
  symbol: string;
  name: string;
  /** Stelix chain id: 'arc-mainnet' | 'bnb' | 'base' | 'ethereum' | 'polygon' | 'solana' | 'plasma'. */
  chainId: string;
  address: string;
  pairAddress: string | null;
  priceUsd: number | null;
  change24h: number | null;
  change1h: number | null;
  /** Market cap in USD. GeckoTerminal often reports market_cap_usd as
   *  null for new pools — then this falls back to FDV (see
   *  marketCapSource) so the MC column is never blank for a listed pair. */
  marketCap: number | null;
  marketCapSource: 'marketcap' | 'fdv' | null;
  fdvUsd: number | null;
  liquidityUsd: number | null;
  volume24h: number | null;
  txns24h: number | null;
  dexId: string | null;
  url: string | null;
  /** Best pair's creation time, ms since epoch, or null when unknown. */
  pairCreatedAt: number | null;
  /** Real logo URL from DexScreener enrichment (info.imageUrl), or null
   *  — the TokenLogo component then resolves one via tokenLogos. */
  iconUrl: string | null;
  /** Top-holdings rows only: the wallet's balance of this token, in
   *  whole tokens, and its USD value (balance x price), or null when
   *  no price is known. Absent on every other Discover row. */
  balanceAmount?: number | null;
  holdingValueUsd?: number | null;
}

export interface DiscoverResult {
  tokens: DiscoverToken[];
  source: 'dexscreener' | 'geckoterminal' | 'coinmarketcap' | 'unavailable';
  error: string | null;
  updatedAt: number;
}

export type DiscoverTab = 'trending' | 'gainers' | 'new' | 'alpha' | 'smc';
export type DiscoverSort = 'trending' | 'volume' | 'marketcap' | 'newest' | 'gainers';

export interface DiscoverFilters {
  minLiquidityUsd?: number | null;
  minVolume24h?: number | null;
  minMarketCap?: number | null;
  /** Only pairs created within the last N ms (null = any age). */
  maxAgeMs?: number | null;
  /** Only pairs created within the last 24h. */
  newOnly?: boolean;
  dexId?: string | null;
  chainId?: string | 'all' | null;
  query?: string;
  /** `chainId:address` keys (lowercase address) to exclude — the
   *  hidden registry rows plus the device's locally hidden tokens.
   *  The caller builds the set (see lib/adminSync.ts
   *  registryHiddenKeys + lib/importToken.ts loadHiddenTokens);
   *  this filter only compares keys, so it stays pure. */
  hiddenKeys?: Set<string> | null;
}

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

const FETCH_TIMEOUT_MS = 8000;
const MAX_BATCH_ADDRESSES = 30;
/** GeckoTerminal free-tier page cap: pages 1–10 only. Page 11+ returns
 *  HTTP 401 ("exceeds the allowed max number for page (10)"), so the
 *  screen stops paging at page 10 and never requests page 11. At 20
 *  pools per page that is at most ~200 pools per network. */
const GECKO_MAX_PAGE = 10;
/** GeckoTerminal default page size for trending_pools / new_pools.
 *  A page that returns this many pools is treated as full — there may
 *  be another page after it. */
const GECKO_PAGE_SIZE = 20;

async function fetchWithTimeout(
  url: string,
  fetchImpl: FetchImpl = fetch,
  ms = FETCH_TIMEOUT_MS,
): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetchImpl(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Stelix chain ids shown in the Discover chain filter — usable chains
 *  only (a coming-soon chain has no prices or pairs to discover). */
export const DISCOVER_CHAINS: { id: string; label: string }[] = USABLE_CHAINS.map((c) => ({
  id: c.id,
  label: c.id === 'bnb' ? 'BNB' : getChainDisplayName(c),
}));

/** GeckoTerminal network slugs for the Stelix chains (from chains.ts). */
export function discoverNetworks(chainId: string | 'all'): string[] {
  if (chainId === 'all') return USABLE_CHAINS.map((c) => c.geckoTerminalNetwork);
  return [getChain(chainId).geckoTerminalNetwork];
}

/**
 * Map an upstream chain/network slug (GeckoTerminal network id or
 * DexScreener chain id) to a Stelix chain id, derived from
 * USABLE_CHAINS — never hardcoded. Needed because the upstream slugs
 * do not always equal the Stelix id: GeckoTerminal and DexScreener
 * both call Arc mainnet "arc", while the Stelix id is "arc-mainnet".
 * Without this, Arc rows map to a dead "arc" id and the active-chain
 * filter drops them — the same "0 tokens" symptom, one layer down.
 * A slug that already is a usable Stelix id passes through; an
 * unknown slug falls back to normalizeChainId.
 */
export function resolveUpstreamChainId(slug: string): string {
  const normalized = normalizeChainId(slug);
  if (USABLE_CHAINS.some((c) => c.id === normalized)) return normalized;
  const bySlug = USABLE_CHAINS.find(
    (c) => c.geckoTerminalNetwork === normalized || c.dexScreenerChainId === normalized,
  );
  return bySlug ? bySlug.id : normalized;
}

/**
 * Resolve the chain a Discover row belongs to, so the row always has
 * a chain label. Rows that carry a chain from the upstream feed keep
 * it. BSC Alpha rows carry none in the feed — the tab lists BNB-chain
 * tokens, so they resolve to 'bnb'. Anything else with no chain falls
 * back to the default chain rather than rendering a blank label
 * (unreachable for displayed rows: the filters drop unknown chains
 * before display).
 */
export function resolveDiscoverChainId(
  token: Pick<DiscoverToken, 'chainId' | 'address'>,
): string {
  if (token.chainId) return token.chainId;
  if (token.address.startsWith('cmc:')) return 'bnb';
  return getChain(token.chainId).id;
}

/** User-facing chain label for a Discover row — the short chain name
 *  beside the token, the way DexScreener shows it. Uses the shared
 *  display helper, so network-type words never appear. `chains` is
 *  the list the name is shown alongside (pass the available chains
 *  when known) so colliding names disambiguate by chain id. */
export function discoverChainLabel(
  token: Pick<DiscoverToken, 'chainId' | 'address'>,
  chains?: readonly { id: string; name: string; chainId: number | null }[],
): string {
  const id = resolveDiscoverChainId(token);
  // Same short labels as the chain filter chips (BNB, not "BNB Chain").
  const chip = DISCOVER_CHAINS.find((c) => c.id === id);
  if (chip) return chip.label;
  return getChainDisplayName(getChain(id), chains);
}

/** "pancakeswap_v2" -> "PancakeSwap V2" for display. */
export function prettyDexId(dexId: string | null): string {
  if (!dexId) return '—';
  return dexId
    .split(/[-_ ]+/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

/** "2h ago" / "3d ago" / "12m ago" / "just now" for a pair/token age. */
export function formatTokenAge(createdAtMs: number | null, nowMs = Date.now()): string {
  if (createdAtMs === null) return '—';
  const diff = Math.max(0, nowMs - createdAtMs);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo}mo ago`;
  return `${Math.floor(mo / 12)}y ago`;
}

// ---------------------------------------------------------------------------
// Mappers (exported for tests)
// ---------------------------------------------------------------------------

interface DexScreenerPairLike {
  chainId?: string;
  dexId?: string;
  url?: string;
  pairAddress?: string;
  baseToken?: { symbol?: string; name?: string; address?: string };
  priceUsd?: string;
  priceChange?: { h24?: number; h1?: number };
  marketCap?: number;
  fdv?: number;
  liquidity?: { usd?: number };
  volume?: { h24?: number };
  txns?: { h24?: { buys?: number; sells?: number } };
  pairCreatedAt?: number;
  info?: { imageUrl?: string };
}

/** Map one DexScreener pair to a DiscoverToken (best-pair rows only). */
export function mapDexScreenerPair(p: DexScreenerPairLike): DiscoverToken {
  const mc = num(p.marketCap);
  const fdv = num(p.fdv);
  return {
    symbol: p.baseToken?.symbol ?? '',
    name: p.baseToken?.name ?? '',
    chainId: resolveUpstreamChainId(p.chainId ?? ''),
    address: p.baseToken?.address ?? '',
    pairAddress: p.pairAddress ?? null,
    priceUsd: p.priceUsd ? Number(p.priceUsd) : null,
    change24h: typeof p.priceChange?.h24 === 'number' ? p.priceChange.h24 : null,
    change1h: typeof p.priceChange?.h1 === 'number' ? p.priceChange.h1 : null,
    marketCap: mc ?? fdv,
    marketCapSource: mc !== null ? 'marketcap' : fdv !== null ? 'fdv' : null,
    fdvUsd: fdv,
    liquidityUsd: num(p.liquidity?.usd),
    volume24h: num(p.volume?.h24),
    txns24h:
      typeof p.txns?.h24?.buys === 'number' || typeof p.txns?.h24?.sells === 'number'
        ? (p.txns.h24.buys ?? 0) + (p.txns.h24.sells ?? 0)
        : null,
    dexId: p.dexId ?? null,
    url: p.url ?? null,
    pairCreatedAt: typeof p.pairCreatedAt === 'number' ? p.pairCreatedAt : null,
    iconUrl: p.info?.imageUrl ?? null,
  };
}

interface GeckoPoolLike {
  id?: string;
  attributes?: {
    address?: string;
    name?: string;
    base_token_price_usd?: string;
    market_cap_usd?: string | null;
    fdv_usd?: string;
    reserve_in_usd?: string;
    pool_created_at?: string;
    price_change_percentage?: { h24?: string; h1?: string };
    volume_usd?: { h24?: string };
    transactions?: { h24?: { buys?: number; sells?: number } };
  };
  relationships?: {
    base_token?: { data?: { id?: string } };
    network?: { data?: { id?: string } };
    dex?: { data?: { id?: string } };
  };
}

/** Map one GeckoTerminal pool to a DiscoverToken. The base token's
 *  symbol comes from the pool name ("SYMBOL / QUOTE"); the full name and
 *  logo are filled by DexScreener enrichment (see enrichWithDexScreener). */
export function mapGeckoPool(pool: GeckoPoolLike): DiscoverToken {
  const a = pool.attributes ?? {};
  const networkId =
    pool.relationships?.network?.data?.id ?? pool.id?.split('_')[0] ?? '';
  const baseId = pool.relationships?.base_token?.data?.id ?? '';
  const address = baseId.includes('_') ? baseId.split('_').slice(1).join('_') : baseId;
  const name = a.name ?? '';
  const symbol = name.split('/')[0]?.trim() ?? '';
  const mc = num(a.market_cap_usd);
  const fdv = num(a.fdv_usd);
  const h24 = a.transactions?.h24;
  return {
    symbol,
    name: symbol,
    chainId: resolveUpstreamChainId(networkId),
    address,
    pairAddress: a.address ?? null,
    priceUsd: num(a.base_token_price_usd),
    change24h: num(a.price_change_percentage?.h24),
    change1h: num(a.price_change_percentage?.h1),
    marketCap: mc ?? fdv,
    marketCapSource: mc !== null ? 'marketcap' : fdv !== null ? 'fdv' : null,
    fdvUsd: fdv,
    liquidityUsd: num(a.reserve_in_usd),
    volume24h: num(a.volume_usd?.h24),
    txns24h:
      typeof h24?.buys === 'number' || typeof h24?.sells === 'number'
        ? (h24.buys ?? 0) + (h24.sells ?? 0)
        : null,
    dexId: pool.relationships?.dex?.data?.id ?? null,
    url: null,
    pairCreatedAt: a.pool_created_at ? Date.parse(a.pool_created_at) : null,
    iconUrl: null,
  };
}

// ---------------------------------------------------------------------------
// Pure list helpers (unit-tested)
// ---------------------------------------------------------------------------

function tokenKey(t: DiscoverToken): string {
  return `${t.chainId}:${t.address.toLowerCase()}`;
}

/**
 * One row per token: when the same token has several pools (PONS on
 * three DEXes), keep the highest-liquidity pair and note its DEX.
 * Ties break on 24h volume, then on newest pair.
 */
export function dedupeDiscoverTokens(tokens: DiscoverToken[]): DiscoverToken[] {
  const best = new Map<string, DiscoverToken>();
  for (const t of tokens) {
    if (!t.symbol || !t.address) continue;
    const key = tokenKey(t);
    const cur = best.get(key);
    if (!cur) {
      best.set(key, t);
      continue;
    }
    const liq = t.liquidityUsd ?? -1;
    const curLiq = cur.liquidityUsd ?? -1;
    if (
      liq > curLiq ||
      (liq === curLiq && (t.volume24h ?? -1) > (cur.volume24h ?? -1)) ||
      (liq === curLiq &&
        (t.volume24h ?? -1) === (cur.volume24h ?? -1) &&
        (t.pairCreatedAt ?? 0) > (cur.pairCreatedAt ?? 0))
    ) {
      best.set(key, t);
    }
  }
  return [...best.values()];
}

/** Client-side advanced filters. Tokens with an unknown pair age are
 *  excluded by maxAgeMs / newOnly — their age cannot be verified.
 *  Tokens on chains that are not active are always dropped, even when
 *  the caller asks for 'all' (all six chains are active as restored
 *  2026-11-27, so this is a no-op until a chain is disabled again). */
export function applyDiscoverFilters(
  tokens: DiscoverToken[],
  filters: DiscoverFilters,
  nowMs = Date.now(),
): DiscoverToken[] {
  const q = (filters.query ?? '').trim().toLowerCase();
  return tokens.filter((t) => {
    if (!isChainActive(t.chainId)) return false;
    if (filters.hiddenKeys && filters.hiddenKeys.has(`${t.chainId}:${t.address.toLowerCase()}`)) return false;
    if (filters.chainId && filters.chainId !== 'all' && t.chainId !== filters.chainId) return false;
    if (filters.dexId && t.dexId !== filters.dexId) return false;
    if (filters.minLiquidityUsd != null && (t.liquidityUsd ?? 0) < filters.minLiquidityUsd) return false;
    if (filters.minVolume24h != null && (t.volume24h ?? 0) < filters.minVolume24h) return false;
    if (filters.minMarketCap != null && (t.marketCap ?? 0) < filters.minMarketCap) return false;
    if (filters.newOnly) {
      if (t.pairCreatedAt === null || nowMs - t.pairCreatedAt > 24 * 60 * 60 * 1000) return false;
    } else if (filters.maxAgeMs != null) {
      if (t.pairCreatedAt === null || nowMs - t.pairCreatedAt > filters.maxAgeMs) return false;
    }
    if (q) {
      const hay = `${t.symbol} ${t.name} ${t.address}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** Rank a token list. Nulls always sort last. */
export function sortDiscoverTokens(tokens: DiscoverToken[], sort: DiscoverSort): DiscoverToken[] {
  const sorted = [...tokens];
  const desc = (a: number | null, b: number | null) => (b ?? -Infinity) - (a ?? -Infinity);
  switch (sort) {
    case 'volume':
    case 'trending':
      return sorted.sort(
        (a, b) => desc(a.volume24h, b.volume24h) || desc(a.txns24h, b.txns24h),
      );
    case 'marketcap':
      return sorted.sort((a, b) => desc(a.marketCap, b.marketCap));
    case 'newest':
      return sorted.sort((a, b) => desc(a.pairCreatedAt, b.pairCreatedAt));
    case 'gainers':
      return sorted.sort((a, b) => desc(a.change24h, b.change24h));
    default:
      return sorted;
  }
}

// ---------------------------------------------------------------------------
// DexScreener enrichment (batch token lookup, grouped per chain)
// ---------------------------------------------------------------------------

/**
 * Fill name / logo / market cap / price / pair age from DexScreener's
 * batch token endpoint (one call per chain, up to 30 addresses each).
 * Best-effort: a failed lookup leaves the token exactly as it was.
 */
export async function enrichWithDexScreener(
  tokens: DiscoverToken[],
  fetchImpl: FetchImpl = fetch,
): Promise<DiscoverToken[]> {
  if (tokens.length === 0) return tokens;
  const byChain = new Map<string, DiscoverToken[]>();
  for (const t of tokens) {
    const list = byChain.get(t.chainId) ?? [];
    list.push(t);
    byChain.set(t.chainId, list);
  }
  // address (lowercase) -> best DexScreener pair for that token
  const bestByAddress = new Map<string, DexScreenerPairLike>();
  await Promise.all(
    [...byChain.entries()].map(async ([chainId, group]) => {
      const chain = getChain(chainId);
      for (let i = 0; i < group.length; i += MAX_BATCH_ADDRESSES) {
        const chunk = group.slice(i, i + MAX_BATCH_ADDRESSES);
        try {
          const res = await fetchWithTimeout(
            `https://api.dexscreener.com/latest/dex/tokens/${chunk
              .map((t) => encodeURIComponent(t.address))
              .join(',')}`,
            fetchImpl,
          );
          if (!res.ok) continue;
          const json = await res.json();
          const pairs: DexScreenerPairLike[] = Array.isArray(json?.pairs) ? json.pairs : [];
          for (const p of pairs) {
            if (!p.baseToken?.address) continue;
            // Prefer a pair on the token's own chain, then highest liquidity.
            const onChain = p.chainId === chain.dexScreenerChainId;
            const key = `${chainId}:${p.baseToken.address.toLowerCase()}`;
            const cur = bestByAddress.get(key);
            const curLiq = cur ? Number(cur.liquidity?.usd ?? 0) : -1;
            const curOnChain = cur ? cur.chainId === chain.dexScreenerChainId : false;
            const liq = Number(p.liquidity?.usd ?? 0);
            if (!cur || (onChain && !curOnChain) || (onChain === curOnChain && liq > curLiq)) {
              bestByAddress.set(key, p);
            }
          }
        } catch {
          // Enrichment is best-effort — the GeckoTerminal row stays.
        }
      }
    }),
  );
  if (bestByAddress.size === 0) return tokens;
  return tokens.map((t) => {
    const p = bestByAddress.get(`${t.chainId}:${t.address.toLowerCase()}`);
    if (!p) return t;
    const enriched = mapDexScreenerPair(p);
    return {
      ...t,
      symbol: t.symbol || enriched.symbol,
      name: enriched.name || t.name,
      iconUrl: enriched.iconUrl ?? t.iconUrl,
      priceUsd: t.priceUsd ?? enriched.priceUsd,
      change24h: t.change24h ?? enriched.change24h,
      change1h: t.change1h ?? enriched.change1h,
      marketCap: t.marketCap ?? enriched.marketCap,
      marketCapSource: t.marketCapSource ?? enriched.marketCapSource,
      fdvUsd: t.fdvUsd ?? enriched.fdvUsd,
      liquidityUsd: t.liquidityUsd ?? enriched.liquidityUsd,
      volume24h: t.volume24h ?? enriched.volume24h,
      txns24h: t.txns24h ?? enriched.txns24h,
      pairAddress: t.pairAddress ?? enriched.pairAddress,
      dexId: t.dexId ?? enriched.dexId,
      url: t.url ?? enriched.url,
      pairCreatedAt: t.pairCreatedAt ?? enriched.pairCreatedAt,
    };
  });
}

// ---------------------------------------------------------------------------
// Fetchers
// ---------------------------------------------------------------------------

async function fetchGeckoPools(
  url: string,
  fetchImpl: FetchImpl,
): Promise<DiscoverToken[]> {
  const res = await fetchWithTimeout(url, fetchImpl);
  if (!res.ok) throw new Error('Trending data is unavailable right now.');
  const json = await res.json();
  const pools: GeckoPoolLike[] = Array.isArray(json?.data) ? json.data : [];
  return pools.map(mapGeckoPool).filter((t) => t.symbol && t.address);
}

interface PerNetworkPoolsResult {
  tokens: DiscoverToken[];
  /** True only when EVERY network call failed — a feed failure, not a
   *  genuinely quiet chain. Callers must not confuse the two: a
   *  successful-but-empty page is an honest empty, never an error. */
  allFailed: boolean;
  /** True when any network's page came back full (20 pools) — another
   *  page may exist for that network. */
  anyFullPage: boolean;
}

/**
 * Fetch one page of a GeckoTerminal per-network pool list
 * (`trending_pools` or `new_pools`) for every usable network behind
 * the requested chain — one call per network, in parallel. A single
 * network failing never fails the whole page; only when every network
 * fails does allFailed come back true.
 */
async function fetchPerNetworkPools(
  endpoint: 'trending_pools' | 'new_pools',
  chainId: string | 'all',
  page: number,
  fetchImpl: FetchImpl,
): Promise<PerNetworkPoolsResult> {
  const networks = discoverNetworks(chainId);
  const settled = await Promise.all(
    networks.map((n) =>
      fetchGeckoPools(
        `https://api.geckoterminal.com/api/v2/networks/${encodeURIComponent(n)}/${endpoint}?page=${page}`,
        fetchImpl,
      ).then(
        (tokens) => ({ tokens, ok: true as const }),
        () => ({ tokens: [] as DiscoverToken[], ok: false as const }),
      ),
    ),
  );
  return {
    tokens: settled.flatMap((s) => s.tokens),
    allFailed: settled.length > 0 && settled.every((s) => !s.ok),
    anyFullPage: settled.some((s) => s.ok && s.tokens.length >= GECKO_PAGE_SIZE),
  };
}

/** Trending / Gainers from GeckoTerminal trending pools, PER NETWORK
 *  (page 1). Throws when every network fails, so the caller can fall
 *  back to DexScreener boosts; a genuinely quiet chain returns [] and
 *  must NOT trigger the fallback. */
async function fetchTrendingPools(
  chainId: string | 'all',
  fetchImpl: FetchImpl,
): Promise<DiscoverToken[]> {
  const per = await fetchPerNetworkPools('trending_pools', chainId, 1, fetchImpl);
  if (per.allFailed) throw new Error('Trending tokens are unavailable right now.');
  return per.tokens;
}

/** New pairs from GeckoTerminal new_pools, one call per network.
 *  Throws when every network fails, so the caller can fall back to
 *  DexScreener profiles; a genuinely quiet chain returns []. */
async function fetchNewPools(
  chainId: string | 'all',
  fetchImpl: FetchImpl,
): Promise<DiscoverToken[]> {
  const per = await fetchPerNetworkPools('new_pools', chainId, 1, fetchImpl);
  if (per.allFailed) throw new Error('New pairs are unavailable right now.');
  return per.tokens;
}

interface DexScreenerBoost {
  chainId?: string;
  tokenAddress?: string;
}

/** Fallback for Trending: DexScreener's most-boosted tokens, enriched. */
async function fetchBoostedTokens(
  limit: number,
  fetchImpl: FetchImpl,
): Promise<DiscoverToken[]> {
  const res = await fetchWithTimeout('https://api.dexscreener.com/token-boosts/top/v1', fetchImpl);
  if (!res.ok) throw new Error('Trending tokens are unavailable right now.');
  const json = await res.json();
  const boosts: DexScreenerBoost[] = Array.isArray(json) ? json : [];
  const seeds: DiscoverToken[] = boosts.slice(0, limit).map((b) => ({
    symbol: '',
    name: '',
    chainId: resolveUpstreamChainId(b.chainId ?? ''),
    address: b.tokenAddress ?? '',
    pairAddress: null,
    priceUsd: null,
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
  }));
  const enriched = await enrichWithDexScreener(
    seeds.filter((t) => t.address),
    fetchImpl,
  );
  return enriched.filter((t) => t.symbol);
}

interface DexScreenerProfile {
  chainId?: string;
  tokenAddress?: string;
  icon?: string;
}

/** Fallback for New: DexScreener's latest token profiles, enriched. */
export async function fetchTokenProfilesNew(
  chainId: string | 'all',
  limit = 30,
  fetchImpl: FetchImpl = fetch,
): Promise<DiscoverResult> {
  try {
    const res = await fetchWithTimeout('https://api.dexscreener.com/token-profiles/latest/v1', fetchImpl);
    if (!res.ok) {
      return {
        tokens: [],
        source: 'unavailable',
        error: 'Token details are unavailable right now.',
        updatedAt: Date.now(),
      };
    }
    const json = await res.json();
    const profiles: DexScreenerProfile[] = Array.isArray(json) ? json : [];
    const wanted = chainId === 'all' ? null : getChain(chainId).dexScreenerChainId;
    const seeds: DiscoverToken[] = profiles
      // Profiles on inactive chains never become rows.
      .filter((p) => p.tokenAddress && isChainActive(resolveUpstreamChainId(p.chainId ?? '')) && (!wanted || p.chainId === wanted))
      .slice(0, limit)
      .map((p) => ({
        symbol: '',
        name: '',
        chainId: resolveUpstreamChainId(p.chainId ?? ''),
        address: p.tokenAddress ?? '',
        pairAddress: null,
        priceUsd: null,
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
        iconUrl: p.icon ?? null,
      }));
    const enriched = await enrichWithDexScreener(seeds, fetchImpl);
    const tokens = dedupeDiscoverTokens(enriched.filter((t) => t.symbol));
    return { tokens, source: 'dexscreener', error: null, updatedAt: Date.now() };
  } catch (e) {
    return {
      tokens: [],
      source: 'unavailable',
      error: 'Token details are unavailable right now.',
      updatedAt: Date.now(),
    };
  }
}

const TAB_SORT: Record<DiscoverTab, DiscoverSort> = {
  trending: 'trending',
  gainers: 'gainers',
  new: 'newest',
  alpha: 'marketcap',
  // The holdings tab sorts by holding value, not market cap — the
  // screen sorts it directly (see sortSmcHoldings); this entry only
  // keeps the record exhaustive.
  smc: 'marketcap',
};

export interface DiscoverPageResult {
  /** This page's tokens, deduped by chain+address. */
  tokens: DiscoverToken[];
  /** True when the upstream page came back full — a next page may exist.
   *  False when the page was empty or short: the screen stops paging. */
  hasMore: boolean;
  source: DiscoverResult['source'];
  error: string | null;
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// BSC Alpha (CoinMarketCap public listing API, `binance-alpha` tag)
// ---------------------------------------------------------------------------

interface CmcAlphaListing {
  id?: number;
  name?: string;
  symbol?: string;
  dateAdded?: string;
  quotes?: {
    price?: number;
    percentChange1h?: number;
    percentChange24h?: number;
    marketCap?: number;
    fullyDilluttedMarketCap?: number;
    volume24h?: number;
  }[];
}

const CMC_ALPHA_PAGE_SIZE = 100;

/**
 * Map one CoinMarketCap Alpha listing row to a DiscoverToken. The CMC
 * listing feed carries no per-row chain or contract address, so these
 * rows use a stable `cmc:<id>` address (never a real contract address)
 * and the CoinMarketCap icon URL — no logo resolution is needed. The
 * chain resolves to 'bnb': the tab lists BNB-chain (BSC Alpha)
 * tokens, so every Alpha row has a chain label. pairCreatedAt is the
 * CMC dateAdded, so the Newest sort orders by listing date.
 */
export function mapCmcAlphaListing(c: CmcAlphaListing): DiscoverToken {
  const q = c.quotes?.[0];
  const mc = num(q?.marketCap);
  const fdv = num(q?.fullyDilluttedMarketCap);
  return {
    symbol: c.symbol ?? '',
    name: c.name ?? '',
    chainId: 'bnb',
    address: typeof c.id === 'number' ? `cmc:${c.id}` : '',
    pairAddress: null,
    priceUsd: num(q?.price),
    change24h: num(q?.percentChange24h),
    change1h: num(q?.percentChange1h),
    marketCap: mc ?? fdv,
    marketCapSource: mc !== null ? 'marketcap' : fdv !== null ? 'fdv' : null,
    fdvUsd: fdv,
    liquidityUsd: null,
    volume24h: num(q?.volume24h),
    txns24h: null,
    dexId: null,
    url: null,
    pairCreatedAt: c.dateAdded ? Date.parse(c.dateAdded) : null,
    iconUrl:
      typeof c.id === 'number'
        ? `https://s2.coinmarketcap.com/static/img/coins/64x64/${c.id}.png`
        : null,
  };
}

/**
 * Load ONE page of BSC Alpha tokens (100 per page, market-cap
 * order) from CoinMarketCap's public listing API. No key, no auth.
 * A failed page reports unavailable rather than fabricating rows.
 * The tab label is "BSC Alpha"; the CMC query tag stays
 * `binance-alpha` — only the label changed.
 */
export async function fetchAlphaPage(
  page = 1,
  fetchImpl: FetchImpl = fetch,
): Promise<DiscoverPageResult> {
  const safePage = Math.max(1, Math.floor(page));
  const start = (safePage - 1) * CMC_ALPHA_PAGE_SIZE + 1;
  try {
    const res = await fetchWithTimeout(
      `https://api.coinmarketcap.com/data-api/v3/cryptocurrency/listing?start=${start}&limit=${CMC_ALPHA_PAGE_SIZE}&sortBy=market_cap&sortType=desc&convert=USD&tagSlugs=binance-alpha`,
      fetchImpl,
    );
    if (!res.ok) throw new Error('BSC Alpha tokens are unavailable right now.');
    const json = await res.json();
    const list: CmcAlphaListing[] = Array.isArray(json?.data?.cryptoCurrencyList)
      ? json.data.cryptoCurrencyList
      : [];
    const total = num(json?.data?.totalCount);
    if (list.length === 0) {
      return {
        tokens: [],
        hasMore: false,
        source: 'unavailable',
        error: 'BSC Alpha tokens are unavailable right now.',
        updatedAt: Date.now(),
      };
    }
    const tokens = list.map(mapCmcAlphaListing).filter((t) => t.symbol && t.address);
    const hasMore =
      list.length >= CMC_ALPHA_PAGE_SIZE &&
      (total === null || start + list.length - 1 < total);
    return {
      tokens: sortDiscoverTokens(tokens, 'marketcap'),
      hasMore,
      source: 'coinmarketcap',
      error: null,
      updatedAt: Date.now(),
    };
  } catch (e) {
    return {
      tokens: [],
      hasMore: false,
      source: 'unavailable',
      error: 'BSC Alpha tokens are unavailable right now.',
      updatedAt: Date.now(),
    };
  }
}

/**
 * Load ONE page of a Discover tab (infinite scroll).
 * Trending / Gainers read GeckoTerminal trending_pools PER NETWORK
 * (one call per usable network behind the selected chain — "All
 * chains" aggregates them); New Pairs reads new_pools per network.
 * Pages run 1–10 only (GeckoTerminal free-tier cap): a full page
 * below 10 reports hasMore, a short/empty page or page 10 stops
 * paging. That yields at most ~200 pools per network — an honest
 * ceiling, never "thousands". Rows are deduped by chain+address,
 * enriched with DexScreener logos/names, filtered to the chain and
 * ranked per tab. A page whose networks ALL fail reports unavailable
 * (existing error text); a page that succeeds but returns no pools
 * is a genuinely quiet chain — tokens [] with NO error, so the screen
 * shows the honest empty state instead of a failure. No DexScreener
 * fallback here — a failed page reports unavailable rather than
 * fabricating rows (fetchDiscoverTab keeps the fallback for its
 * single-shot callers).
 * BSC Alpha reads CoinMarketCap's public listing API (see
 * fetchAlphaPage) — no chain filter or enrichment applies there.
 */
export async function fetchDiscoverPage(
  tab: DiscoverTab,
  chainId: string | 'all' = 'all',
  page = 1,
  fetchImpl: FetchImpl = fetch,
): Promise<DiscoverPageResult> {
  const safePage = Math.max(1, Math.floor(page));
  // BSC Alpha has its own feed (CoinMarketCap) — no chain filter
  // or DexScreener enrichment applies.
  if (tab === 'alpha') return fetchAlphaPage(safePage, fetchImpl);
  // Top holdings has its own fetcher (fetchSmcHoldings) — it never
  // goes through the GeckoTerminal page path.
  if (tab === 'smc') {
    return { tokens: [], hasMore: false, source: 'dexscreener', error: null, updatedAt: Date.now() };
  }
  // The free tier ends at page 10 (page 11+ is HTTP 401) — never
  // request beyond it; the screen already stops paging at 10.
  if (safePage > GECKO_MAX_PAGE) {
    return { tokens: [], hasMore: false, source: 'geckoterminal', error: null, updatedAt: Date.now() };
  }
  try {
    const endpoint = tab === 'new' ? 'new_pools' : 'trending_pools';
    const per = await fetchPerNetworkPools(endpoint, chainId, safePage, fetchImpl);
    if (per.allFailed) {
      return {
        tokens: [],
        hasMore: false,
        source: 'unavailable',
        error:
          tab === 'new'
            ? 'New pools are unavailable right now — no data was fabricated.'
            : 'Trending pools are unavailable right now — no data was fabricated.',
        updatedAt: Date.now(),
      };
    }
    if (per.tokens.length === 0) {
      // Genuinely quiet chain/networks — NOT a feed failure.
      return { tokens: [], hasMore: false, source: 'geckoterminal', error: null, updatedAt: Date.now() };
    }
    const deduped = dedupeDiscoverTokens(per.tokens);
    const enriched = await enrichWithDexScreener(deduped, fetchImpl);
    const filtered = applyDiscoverFilters(enriched, { chainId });
    return {
      tokens: sortDiscoverTokens(filtered, TAB_SORT[tab]),
      hasMore: per.anyFullPage && safePage < GECKO_MAX_PAGE,
      source: 'geckoterminal',
      error: null,
      updatedAt: Date.now(),
    };
  } catch (e) {
    return {
      tokens: [],
      hasMore: false,
      source: 'unavailable',
      error: 'Tokens are unavailable right now.',
      updatedAt: Date.now(),
    };
  }
}

/**
 * Load one Discover tab. `chainId` is a Stelix chain id or 'all'.
 * Trending / Gainers share the GeckoTerminal per-network trending
 * feed with different rankings; New uses GeckoTerminal new pools per
 * network. Each tab has a DexScreener fallback when its primary feed
 * FAILS (every network erroring). A feed that succeeds but returns
 * no pools is a genuinely quiet chain — it returns empty with no
 * error and does NOT trigger the fallback.
 */
export async function fetchDiscoverTab(
  tab: DiscoverTab,
  chainId: string | 'all' = 'all',
  limit = 30,
  fetchImpl: FetchImpl = fetch,
): Promise<DiscoverResult> {
  try {
    let tokens: DiscoverToken[] = [];
    let source: DiscoverResult['source'] = 'geckoterminal';
    if (tab === 'new') {
      let failed = false;
      try {
        tokens = await fetchNewPools(chainId, fetchImpl);
      } catch {
        failed = true;
      }
      if (failed) {
        const fb = await fetchTokenProfilesNew(chainId, limit, fetchImpl);
        if (fb.tokens.length > 0) return { ...fb, tokens: fb.tokens.slice(0, limit) };
      } else if (tokens.length === 0) {
        // Genuinely quiet chain — not a failure, no fallback.
        return { tokens: [], source: 'geckoterminal', error: null, updatedAt: Date.now() };
      }
    } else {
      let failed = false;
      try {
        tokens = await fetchTrendingPools(chainId, fetchImpl);
      } catch {
        failed = true;
      }
      if (failed) {
        const boosted = await fetchBoostedTokens(limit, fetchImpl).catch(() => [] as DiscoverToken[]);
        if (boosted.length > 0) {
          const out = applyDiscoverFilters(dedupeDiscoverTokens(boosted), { chainId });
          return {
            tokens: sortDiscoverTokens(out, TAB_SORT[tab]).slice(0, limit),
            source: 'dexscreener',
            error: null,
            updatedAt: Date.now(),
          };
        }
      } else if (tokens.length === 0) {
        // Genuinely quiet chain — not a failure, no fallback.
        return { tokens: [], source: 'geckoterminal', error: null, updatedAt: Date.now() };
      }
    }
    if (tokens.length === 0) {
      return {
        tokens: [],
        source: 'unavailable',
        error:
          tab === 'new'
            ? 'New pools are unavailable right now — no data was fabricated.'
            : 'Trending pools are unavailable right now — no data was fabricated.',
        updatedAt: Date.now(),
      };
    }
    const deduped = dedupeDiscoverTokens(tokens);
    const enriched = await enrichWithDexScreener(deduped, fetchImpl);
    const filtered = applyDiscoverFilters(enriched, { chainId });
    return {
      tokens: sortDiscoverTokens(filtered, TAB_SORT[tab]).slice(0, limit),
      source,
      error: null,
      updatedAt: Date.now(),
    };
  } catch (e) {
    return {
      tokens: [],
      source: 'unavailable',
      error: 'Tokens are unavailable right now.',
      updatedAt: Date.now(),
    };
  }
}

// ---------------------------------------------------------------------------
// Top holdings (one configured wallet, across the active EVM chains)
// ---------------------------------------------------------------------------

/** How many holdings the tab shows at most, by value. */
export const SMC_TOP_HOLDINGS_CAP = 20;

const SMC_WALLET_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** True for a well-formed EVM wallet address — the only shape the
 *  holdings tab ever fetches for. Anything else is "not set". */
export function isSmcDaoWalletAddress(v: unknown): v is string {
  return typeof v === 'string' && SMC_WALLET_ADDRESS_RE.test(v.trim());
}

/**
 * Public Blockscout v2 instances (keyless, no account) — the same
 * instances History already uses (see lib/history.ts). No public
 * Blockscout exists for BNB or Polygon, and Plasma's explorer is
 * Routescan-based, so those chains use the RPC balance check below.
 */
const SMC_BLOCKSCOUT_BASES: Record<string, string> = {
  'arc-mainnet': 'https://explorer.arc.io',
  ethereum: 'https://eth.blockscout.com',
  base: 'https://base.blockscout.com',
};

interface SmcRawHolding {
  chainId: string;
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  amount: number;
}

interface BlockscoutTokenBalance {
  token?: { address?: string; symbol?: string; name?: string; decimals?: string | number };
  value?: string;
}

/** ERC-20 balances for one wallet on a Blockscout-covered chain.
 *  GET /api/v2/addresses/<address>/token-balances — a plain array
 *  (an { items } wrapper is accepted too). Throws on a failed call,
 *  so the caller can tell "chain failed" from "chain is quiet". */
async function fetchBlockscoutTokenBalances(
  chain: ChainConfig,
  walletAddress: string,
  fetchImpl: FetchImpl,
): Promise<SmcRawHolding[]> {
  const base = SMC_BLOCKSCOUT_BASES[chain.id];
  if (!base) return [];
  const res = await fetchWithTimeout(
    `${base}/api/v2/addresses/${walletAddress}/token-balances`,
    fetchImpl,
  );
  if (!res.ok) throw new Error('Holdings are unavailable right now.');
  const json = await res.json();
  const items: BlockscoutTokenBalance[] = Array.isArray(json)
    ? json
    : Array.isArray(json?.items)
      ? json.items
      : [];
  const out: SmcRawHolding[] = [];
  for (const item of items) {
    const address = item.token?.address;
    const decimals =
      typeof item.token?.decimals === 'number'
        ? item.token.decimals
        : Number(item.token?.decimals ?? NaN);
    if (!address || !Number.isFinite(decimals) || typeof item.value !== 'string') continue;
    let raw: bigint;
    try {
      raw = BigInt(item.value);
    } catch {
      continue;
    }
    if (raw <= 0n) continue;
    out.push({
      chainId: chain.id,
      address,
      symbol: item.token?.symbol ?? '',
      name: item.token?.name ?? '',
      decimals,
      amount: Number(raw) / 10 ** decimals,
    });
  }
  return out;
}

/** Decimals of the chain's well-known stablecoins, for the RPC
 *  balance check on chains without a public Blockscout instance.
 *  BNB stablecoins are 18 decimals; Polygon and Plasma are 6. */
const SMC_STABLECOIN_DECIMALS: Record<string, number> = {
  bnb: 18,
  polygon: 6,
  plasma: 6,
};

/** Balance of one ERC-20 for one wallet via a plain eth_call
 *  (balanceOf), no key. Returns 0 with ok false on any failure — a
 *  single token failing must never fail the whole chain, but the
 *  caller needs to know whether the chain answered at all. */
async function fetchRpcTokenBalance(
  chain: ChainConfig,
  tokenAddress: string,
  walletAddress: string,
  decimals: number,
  fetchImpl: FetchImpl,
): Promise<{ amount: number; ok: boolean }> {
  try {
    const data = `0x70a08231${walletAddress.slice(2).toLowerCase().padStart(64, '0')}`;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const rpcRes = await fetchImpl(chain.rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'eth_call',
          params: [{ to: tokenAddress, data }, 'latest'],
        }),
        signal: ctrl.signal,
      });
      if (!rpcRes.ok) return { amount: 0, ok: false };
      const json = await rpcRes.json();
      const hex = typeof json?.result === 'string' ? json.result : '';
      if (!/^0x[0-9a-fA-F]+$/.test(hex)) return { amount: 0, ok: false };
      const raw = BigInt(hex);
      return { amount: raw <= 0n ? 0 : Number(raw) / 10 ** decimals, ok: true };
    } finally {
      clearTimeout(t);
    }
  } catch {
    return { amount: 0, ok: false };
  }
}

/**
 * Holdings on a chain with no public Blockscout instance: check the
 * balances of the tokens the wallet can hold there that we already
 * know — the chain's stablecoins plus the registry tokens for the
 * chain. A token nobody registered and nobody holds as a stablecoin
 * cannot be seen this way; the Blockscout chains above see everything.
 * ok is false only when every check failed (the RPC never answered)
 * — a single token failing never fails the chain — and true when
 * there was nothing to check.
 */
async function fetchRpcKnownTokenBalances(
  chain: ChainConfig,
  walletAddress: string,
  registryTokens: readonly { chainId: string; address: string; decimals: number }[],
  fetchImpl: FetchImpl,
): Promise<{ holdings: SmcRawHolding[]; ok: boolean }> {
  const known = new Map<string, { decimals: number; symbol: string; name: string }>();
  const stableDec = SMC_STABLECOIN_DECIMALS[chain.id] ?? 6;
  for (const [slot, addr] of Object.entries(chain.stablecoins ?? {})) {
    if (addr) known.set(addr.toLowerCase(), { decimals: stableDec, symbol: slot, name: slot });
  }
  if (chain.exitStablecoinAddress) {
    known.set(chain.exitStablecoinAddress.toLowerCase(), {
      decimals: stableDec,
      symbol: chain.exitStablecoin,
      name: chain.exitStablecoin,
    });
  }
  for (const t of registryTokens) {
    if (t.chainId === chain.id && t.address) {
      known.set(t.address.toLowerCase(), { decimals: t.decimals, symbol: '', name: '' });
    }
  }
  const results = await Promise.all(
    [...known.entries()].map(async ([address, meta]) => {
      const { amount, ok } = await fetchRpcTokenBalance(chain, address, walletAddress, meta.decimals, fetchImpl);
      return { address, meta, amount, ok };
    }),
  );
  const holdings: SmcRawHolding[] = results
    .filter((r) => r.amount > 0)
    .map((r) => ({ chainId: chain.id, address: r.address, symbol: r.meta.symbol, name: r.meta.name, decimals: r.meta.decimals, amount: r.amount }));
  return { holdings, ok: results.length === 0 || results.some((r) => r.ok) };
}

/** Native (gas-asset) balance for one wallet on a Blockscout-covered
 *  chain: GET /api/v2/addresses/<address> -> coin_balance, in wei
 *  (always 18 decimals — see EVM_NATIVE_RPC_DECIMALS). Throws on a
 *  failed call, so the caller can fall back to the plain RPC read. */
async function fetchBlockscoutCoinBalance(
  chain: ChainConfig,
  walletAddress: string,
  fetchImpl: FetchImpl,
): Promise<bigint> {
  const base = SMC_BLOCKSCOUT_BASES[chain.id];
  if (!base) throw new Error('Holdings are unavailable right now.');
  const res = await fetchWithTimeout(`${base}/api/v2/addresses/${walletAddress}`, fetchImpl);
  if (!res.ok) throw new Error('Holdings are unavailable right now.');
  const json = await res.json();
  const raw = typeof json?.coin_balance === 'string' ? json.coin_balance : '';
  if (!/^\d+$/.test(raw)) throw new Error('Holdings are unavailable right now.');
  return BigInt(raw);
}

/** Native balance via a plain eth_getBalance RPC call (wei). Throws
 *  on any failure — the caller treats it as "chain failed". */
async function fetchRpcNativeBalanceWei(
  chain: ChainConfig,
  walletAddress: string,
  fetchImpl: FetchImpl,
): Promise<bigint> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const rpcRes = await fetchImpl(chain.rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'eth_getBalance',
        params: [walletAddress, 'latest'],
      }),
      signal: ctrl.signal,
    });
    if (!rpcRes.ok) throw new Error('Holdings are unavailable right now.');
    const json = await rpcRes.json();
    const hex = typeof json?.result === 'string' ? json.result : '';
    if (!/^0x[0-9a-fA-F]+$/.test(hex)) throw new Error('Holdings are unavailable right now.');
    return BigInt(hex);
  } finally {
    clearTimeout(t);
  }
}

/**
 * The wallet's native holding on one chain, as a SmcRawHolding, or
 * null when the balance is zero. Never throws: when every source
 * fails it reports ok false (a failed chain) with no holding, so one
 * chain failing never fails the whole tab. Blockscout's address
 * endpoint is tried first where a public instance exists (Arc,
 * Ethereum, Base) — the plain RPC read is only the fallback there —
 * and the RPC read is the path where there is no public Blockscout
 * instance (BNB, Polygon, Plasma). The holding is priced through its
 * wrapped twin (see wrappedNativeAddress) so the row carries the
 * same price as the wrapped token; a chain with no wrapped twin
 * keeps a `native:<chain>` address, shows its balance with no
 * price, and never opens a token detail page.
 */
async function fetchNativeHolding(
  chain: ChainConfig,
  walletAddress: string,
  fetchImpl: FetchImpl,
): Promise<{ holding: SmcRawHolding | null; ok: boolean }> {
  let wei: bigint | null = null;
  if (SMC_BLOCKSCOUT_BASES[chain.id]) {
    try {
      wei = await fetchBlockscoutCoinBalance(chain, walletAddress, fetchImpl);
    } catch {
      wei = null;
    }
  }
  if (wei === null) {
    try {
      wei = await fetchRpcNativeBalanceWei(chain, walletAddress, fetchImpl);
    } catch {
      return { holding: null, ok: false };
    }
  }
  if (wei <= 0n) return { holding: null, ok: true };
  return {
    holding: {
      chainId: chain.id,
      address: wrappedNativeAddress(chain.id) ?? `native:${chain.id}`,
      symbol: chain.nativeSymbol,
      name: chain.nativeName,
      decimals: EVM_NATIVE_RPC_DECIMALS,
      amount: Number(wei) / 10 ** EVM_NATIVE_RPC_DECIMALS,
    },
    ok: true,
  };
}

/** Largest holding value first; holdings with no known price sort last. */
export function sortSmcHoldings(tokens: DiscoverToken[]): DiscoverToken[] {
  return [...tokens].sort((a, b) => {
    const av = a.holdingValueUsd ?? null;
    const bv = b.holdingValueUsd ?? null;
    if (av === null && bv === null) return a.symbol.localeCompare(b.symbol);
    if (av === null) return 1;
    if (bv === null) return -1;
    return bv - av || a.symbol.localeCompare(b.symbol);
  });
}

export interface SmcHoldingsOptions {
  /** Chains to check (defaults to the usable chains). Testnet entries
   *  served by the admin are honoured when passed in. */
  chains?: readonly ChainConfig[];
  /** Registry tokens for the RPC balance check on chains without a
   *  public Blockscout instance (see fetchRpcKnownTokenBalances). */
  registryTokens?: readonly { chainId: string; address: string; decimals: number }[];
  fetchImpl?: FetchImpl;
}

/**
 * Top holdings of one wallet across the active EVM chains, sorted by
 * value, capped at SMC_TOP_HOLDINGS_CAP. Balances come from the
 * keyless Blockscout token lists where a public instance exists
 * (Arc, Ethereum, Base) and from plain RPC balance checks of the
 * known tokens elsewhere (BNB, Polygon, Plasma); the native
 * (gas-asset) balance of every chain is included too, priced through
 * its wrapped twin where one is known — a wallet that only holds
 * native BNB still shows that holding. Prices come from the
 * DexScreener batch lookup, the same enrichment the other tabs use.
 * A chain failing never fails the whole tab; only when every chain
 * fails does the result report unavailable. A wallet with no
 * holdings on any checked chain returns an empty list with no
 * error — a genuinely quiet wallet, never a failure.
 */
export async function fetchSmcHoldings(
  walletAddress: string,
  options: SmcHoldingsOptions = {},
): Promise<DiscoverResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  if (!isSmcDaoWalletAddress(walletAddress)) {
    return { tokens: [], source: 'unavailable', error: null, updatedAt: Date.now() };
  }
  const wallet = walletAddress.trim();
  const chains = (options.chains ?? USABLE_CHAINS).filter(
    (c) => c.kind === 'evm' && typeof c.chainId === 'number' && isChainActive(c.id),
  );
  const registryTokens = options.registryTokens ?? [];
  const settled = await Promise.all(
    chains.map(async (chain) => {
      // ERC-20 balances and the native balance are independent —
      // either one answering means the chain answered.
      const [tokens, native] = await Promise.all([
        (SMC_BLOCKSCOUT_BASES[chain.id]
          ? fetchBlockscoutTokenBalances(chain, wallet, fetchImpl)
              .then((holdings) => ({ holdings, ok: true as const }))
              .catch(() => ({ holdings: [] as SmcRawHolding[], ok: false as const }))
          : fetchRpcKnownTokenBalances(chain, wallet, registryTokens, fetchImpl)
        ),
        fetchNativeHolding(chain, wallet, fetchImpl),
      ]);
      const holdings = [...tokens.holdings];
      if (native.holding) holdings.push(native.holding);
      return { holdings, ok: tokens.ok || native.ok };
    }),
  );
  const allFailed = settled.length > 0 && settled.every((s) => !s.ok);
  if (allFailed) {
    return {
      tokens: [],
      source: 'unavailable',
      error: 'Top holdings are unavailable right now.',
      updatedAt: Date.now(),
    };
  }
  // One row per token per chain; a token seen twice sums its balance.
  const byKey = new Map<string, SmcRawHolding>();
  for (const s of settled) {
    for (const h of s.holdings) {
      if (!h.symbol && !h.address) continue;
      const key = `${h.chainId}:${h.address.toLowerCase()}`;
      const cur = byKey.get(key);
      if (cur) cur.amount += h.amount;
      else byKey.set(key, { ...h });
    }
  }
  const seeds: DiscoverToken[] = [...byKey.values()]
    .filter((h) => h.amount > 0)
    .map((h) => ({
      symbol: h.symbol,
      name: h.name,
      chainId: h.chainId,
      address: h.address,
      pairAddress: null,
      priceUsd: null,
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
      balanceAmount: h.amount,
      holdingValueUsd: null,
    }));
  if (seeds.length === 0) {
    return { tokens: [], source: 'dexscreener', error: null, updatedAt: Date.now() };
  }
  // Rows with a `native:` address have no wrapped twin to price
  // through — DexScreener has no pair for them, so they skip the
  // batch lookup and keep their balance with no price.
  const priced = seeds.filter((s) => !s.address.startsWith('native:'));
  const unpriced = seeds.filter((s) => s.address.startsWith('native:'));
  const enriched = [...(await enrichWithDexScreener(priced, fetchImpl)), ...unpriced];
  const valued = enriched
    .map((t) => {
      const seed = seeds.find(
        (s) => s.chainId === t.chainId && s.address.toLowerCase() === t.address.toLowerCase(),
      );
      return {
        ...t,
        symbol: t.symbol || seed?.symbol || '',
        // The balance source's name wins: a native row keeps the
        // chain's native name instead of its wrapped twin's name.
        name: seed?.name || t.name || '',
        holdingValueUsd:
          t.priceUsd !== null && t.balanceAmount != null ? t.balanceAmount * t.priceUsd : null,
      };
    })
    .filter((t) => t.symbol && t.address);
  return {
    tokens: sortSmcHoldings(valued).slice(0, SMC_TOP_HOLDINGS_CAP),
    source: 'dexscreener',
    error: null,
    updatedAt: Date.now(),
  };
}

/** Search live pairs by symbol, name or token address (DexScreener).
 *  `hiddenKeys` (optional `chainId:address` set) drops hidden tokens
 *  from the results — registry-hidden and locally hidden alike. */
export async function searchTokens(
  query: string,
  limit = 20,
  hiddenKeys?: Set<string> | null,
): Promise<DiscoverResult> {
  const q = query.trim();
  if (!q) return { tokens: [], source: 'dexscreener', error: null, updatedAt: Date.now() };
  try {
    const res = await fetchWithTimeout(
      `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(q)}`,
    );
    if (!res.ok) {
      return { tokens: [], source: 'unavailable', error: 'Search is unavailable right now.', updatedAt: Date.now() };
    }
    const json = await res.json();
    const pairs: DexScreenerPairLike[] = Array.isArray(json?.pairs) ? json.pairs : [];
    const tokens = dedupeDiscoverTokens(
      pairs
        .map(mapDexScreenerPair)
        // Search is global upstream — keep active-chain rows only.
        .filter((t) => t.symbol && t.address && isChainActive(t.chainId)),
    )
      .filter((t) => !hiddenKeys || !hiddenKeys.has(`${t.chainId}:${t.address.toLowerCase()}`))
      .slice(0, limit);
    return { tokens, source: 'dexscreener', error: null, updatedAt: Date.now() };
  } catch (e) {
    return {
      tokens: [],
      source: 'unavailable',
      error: 'Search is unavailable right now.',
      updatedAt: Date.now(),
    };
  }
}

/** Trending pools (GeckoTerminal, DexScreener boosts fallback). */
export async function fetchTrending(limit = 20): Promise<DiscoverResult> {
  return fetchDiscoverTab('trending', 'all', limit);
}

/** New pairs/tokens for a chain (GeckoTerminal new pools, DexScreener
 *  profiles fallback). */
export async function fetchNewTokens(
  chainId: string | 'all' = 'all',
  limit = 30,
): Promise<DiscoverResult> {
  return fetchDiscoverTab('new', chainId, limit);
}

/** Full market data for a discovered token (DexScreener, GeckoTerminal fallback). */
export async function fetchDiscoverTokenDetail(
  chainId: string,
  address: string,
): Promise<TokenMarketData | null> {
  return fetchTokenMarketData(chainId, address);
}
