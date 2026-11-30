/**
 * Admin realtime sync — live polling, NOT push.
 *
 * The wallet polls GET /api/sync on the admin (default
 * https://stelix-admin.pages.dev, overridable with
 * EXPO_PUBLIC_ADMIN_API_URL) and re-applies state only when the server's
 * monotonic `version` changes. There is no websocket / push channel:
 * "live" here means the poll runs every ~45s while the app is open, on
 * foreground, on network-picker open, on pull-to-refresh, and on manual
 * refresh (see store/AppContext.tsx). An admin edit is therefore visible
 * within one poll interval — never after a 5-minute cache or a restart.
 *
 * What one /api/sync response carries:
 * - chains + deletedIds: the authoritative chain registry. A slug in
 *   `deletedIds` (chain tombstone) must NEVER reappear — not from the
 *   built-in fallback, not when the API is down. The last-good sync
 *   payload (chains, fees, tokens, announcements, config,
 *   maintenance, network mode — the FULL parsed response) is
 *   persisted in kv storage (stelix.admin.lastGoodSync.v1) and
 *   re-applied when the fetch fails, so the app still opens with the
 *   last synced state instead of falling back to bare built-ins.
 *   The tombstone / disabled / version / mode keys are kept as
 *   well, for callers that only need those slices.
 * - fees: the latest published fee config, or null when the admin has
 *   never published one. Null is an honest empty state: the wallet uses
 *   its local defaults and SAYS so (source 'default'), it never silently
 *   applies a hardcoded fee over an admin edit.
 * - announcements: unexpired public announcements (audience 'all' or a
 *   chain slug).
 * - config: the latest HMAC-signed app config, or null. The wallet trusts
 *   the server-reported `signatureValid` — the signing secret lives only
 *   on the server, so the wallet cannot verify the HMAC itself.
 * - tokens: the Token/DEX registry (allow/verified list).
 * - maintenance: maintenance mode (see isMaintenanceBlocking).
 * - appUpdate: the latest published app release, or null until the
 *   first one is published — the wallet shows it as an update prompt
 *   when it is newer than the running version (see lib/appUpdate.ts).
 *
 * fetchAdminSync() never throws: on ANY failure it returns null and the
 * wallet keeps its last-known state. It keeps only an in-flight dedup —
 * there is deliberately NO time-based cache any more (the old 5-minute
 * cache in adminChains.ts hid admin edits).
 */
import { getAdminApiBase, mergeAdminChains, type AdminChainRow } from './adminChains';
import { VAULT_DEFAULTS, isChainUsable, type ChainConfig } from './chains';
import { parseCircleArcGate, parseCircleUsycYieldGate, type CircleArcGate, type CircleUsycYieldGate } from './circleTokens';
import { parseCircleProducts, type CircleProducts } from './circleProducts';
import { kvGet, kvSet } from './storage';
import type { AppUpdate } from './appUpdate';

export const ADMIN_POLL_INTERVAL_MS = 45_000;
const FETCH_TIMEOUT_MS = 8000;

export const DELETED_CHAINS_KEY = 'stelix.admin.deletedChains.v1';
export const DISABLED_CHAINS_KEY = 'stelix.admin.disabledChains.v1';
export const SYNC_VERSION_KEY = 'stelix.admin.syncVersion.v1';
export const NETWORK_MODE_KEY = 'stelix.admin.networkMode.v1';
/** Full last-good sync payload (the whole parsed /api/sync response),
 *  so a failed sync still opens the app with the last synced chains,
 *  fees, tokens and network mode. */
export const LAST_GOOD_SYNC_KEY = 'stelix.admin.lastGoodSync.v1';

/** Global testnet/mainnet mode, admin-controlled. null = the admin has
 *  never chosen: the wallet shows all networks, exactly as before. */
export type NetworkMode = 'testnet' | 'mainnet' | null;

/** Fee config as published by the admin (mirrors apps/admin/src/lib/fees.ts). */
export interface AdminFeeConfig {
  autoSellFeePct: number;
  minLockUsd: number;
  maxLockUsd: number;
  defaultPenaltyPct: number;
  twapMinutes: number;
  trailingStopOptions: string;
  defaultSlippagePct: number;
  penaltyDestination: 'burn' | 'treasury' | 'relock';
  /** Hours after locking before a penalty break is allowed (default 24). */
  breakCoolingOffHours: number;
  /** Hours a guardian break waits for approval (default 48). */
  guardianBreakDelayHours: number;
  /** Swaps above this price impact are split or blocked (default 5). */
  maxPriceImpactPct: number;
}

export interface AdminAnnouncement {
  id: number;
  title: string;
  message: string;
  audience: string;
  expires_at: string | null;
  created_at: string;
}

export interface AdminTokenEntry {
  id: number;
  symbol: string;
  chainId: string;
  address: string;
  decimals: number;
  verified: boolean;
  featured: boolean;
  /** Admin-set display order inside My Assets for this chain (lower =
   *  first). The sync returns tokens ordered by (chain, sort_order). */
  sortOrder: number;
  /** Logo URL registered for this token in the admin (uploaded as a file
   *  from the Launchpad page, or the on-chain logoURI for a factory
   *  token). null = no registered logo — the wallet falls back to the
   *  public logo sources and the on-chain factory read. */
  logoUrl: string | null;
  /** True when the admin hid this token: it must not appear in any
   *  wallet list (My Assets, Discover, search, import suggestions).
   *  Hiding is display-only — Pool / Add Liquidity still resolve the
   *  token from the registry (see lib/pool.ts resolvePoolToken).
   *  The server sends `hidden` as 0/1 (D1 row) or true/false; an
   *  older payload without the field parses as false. Optional so
   *  hand-built entries (tests, older callers) still compile —
   *  parseAdminSync always sets it, and every check treats an
   *  absent value as visible. */
  hidden?: boolean;
}

export interface AdminAppConfig {
  version: string;
  minAppVersion: string;
  forceUpgrade: boolean;
  flags: {
    bullLockAutoSell: boolean;
    trailingStop: boolean;
    yieldWhileLocked: boolean;
    groupLocks: boolean;
  };
  signatureValid: boolean;
  publishedAt: string;
}

export interface MaintenanceState {
  enabled: boolean;
  message: string;
  scope: 'all' | 'wallet';
  updatedAt: string | null;
}

export const MAINTENANCE_OFF: MaintenanceState = {
  enabled: false,
  message: '',
  scope: 'wallet',
  updatedAt: null,
};

export interface AdminSyncData {
  version: number;
  chains: AdminChainRow[];
  deletedIds: string[];
  fees: AdminFeeConfig | null;
  feeVersion: number | null;
  announcements: AdminAnnouncement[];
  config: AdminAppConfig | null;
  tokens: AdminTokenEntry[];
  maintenance: MaintenanceState;
  /** Admin's global testnet/mainnet switch (null = never set). */
  networkMode: NetworkMode;
  /** History controls (admin History page, served via /api/sync).
   *  Always present after parsing — missing fields fall back to the
   *  defaults, so a payload from before the admin shipped them still
   *  parses and the screen never blanks. */
  history: HistorySettings;
  /** Admin-managed RPC nodes (admin RPC Nodes page, served via
   *  /api/sync as `rpcNodes`). Enabled nodes only, in try order per
   *  chain — the wallet tries them in order for on-chain history and
   *  falls back to the legacy History RPC endpoint and then to its
   *  built-in public RPCs when a chain has none. Always present after
   *  parsing — a payload from before the admin shipped them parses as
   *  an empty list, so an older payload never blanks the screen. The
   *  full list is saved with the last-good sync payload on-device
   *  (see loadLastGoodSync), so the wallet keeps using its nodes
   *  while the admin API is down. */
  rpcNodes: RpcNodeEntry[];
  /** Latest published app release, or null until the first one is
   *  published — the wallet shows it as an update prompt when it is
   *  newer than the running version (see lib/appUpdate.ts). */
  appUpdate: AppUpdate | null;
  /** ARC gate for the Circle wallet (admin-controlled, default OFF):
   *  ARC is listed in the Circle wallet's default tokens only when
   *  enabled AND a valid contract address is configured (see
   *  lib/circleTokens.ts). Served as circleArcEnabled /
   *  circleArcAddress; a payload from before the admin shipped it
   *  parses as OFF. */
  circleArc: CircleArcGate;
  /** USYC yield gate for the Circle wallet (admin-controlled, default
   *  OFF — see lib/circleTokens.ts). The yield section appears only
   *  when enabled; its content is the honest unavailable state (no
   *  yield figures, no subscribe / redeem flow). Served as
   *  circleUsycYieldEnabled; a payload from before the admin shipped
   *  it parses as OFF. */
  circleUsycYield: CircleUsycYieldGate;
  /** Circle product switches (Admin → Circle Products, served as the
   *  nested `circleProducts` object — see lib/circleProducts.ts).
   *  A switched-off product is hidden / disabled in the app within
   *  one poll (~45s). Always present after parsing — a payload from
   *  before the admin shipped them parses as all-on (except USYC
   *  yield and ARC, which keep their OFF defaults), so an older
   *  payload never blanks the Circle screen. */
  circleProducts: CircleProducts;
}

/** Which History sources render. 'local' = the on-device ledger
 *  only, 'onchain' = fetched rows only, 'both' = merged (default). */
export type HistoryMode = 'local' | 'onchain' | 'both';

/** Admin History controls, as served by /api/sync. */
export interface HistorySettings {
  /** RPC endpoint for the on-chain Transfer-log scans, or null to use
   *  the chain's default public RPC. */
  rpcEndpoint: string | null;
  /** When on, fetched on-chain history is kept on-device and reused
   *  until it goes stale instead of calling the endpoint every time. */
  cacheEnabled: boolean;
  mode: HistoryMode;
}

export const DEFAULT_HISTORY_SETTINGS: HistorySettings = {
  rpcEndpoint: null,
  cacheEnabled: true,
  mode: 'both',
};

/** One admin-managed RPC node, as served by /api/sync. `label` is a
 *  display name only; `enabled` is always true in the sync payload
 *  (the admin serves disabled nodes only on its own Nodes page). */
export interface RpcNodeEntry {
  chainId: string;
  url: string;
  label: string | null;
  enabled: boolean;
}

/**
 * Parse the admin RPC nodes from a /api/sync body. Reads the `rpcNodes`
 * array; every entry is validated — a missing, mistyped or non-https
 * URL, or a bad chain id, drops that entry instead of breaking the
 * list. Order is preserved: it is the try order within each chain.
 */
export function parseRpcNodes(body: unknown): RpcNodeEntry[] {
  if (!isRecord(body) || !Array.isArray(body.rpcNodes)) return [];
  const out: RpcNodeEntry[] = [];
  for (const raw of body.rpcNodes as unknown[]) {
    if (!isRecord(raw)) continue;
    const chainId = typeof raw.chainId === 'string' ? raw.chainId.trim() : '';
    const url = typeof raw.url === 'string' ? raw.url.trim() : '';
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(chainId)) continue;
    if (!/^https?:\/\//i.test(url) || url.length > 500) continue;
    out.push({
      chainId,
      url,
      label: typeof raw.label === 'string' && raw.label !== '' ? raw.label : null,
      enabled: raw.enabled !== false && raw.enabled !== 0,
    });
  }
  return out.filter((n) => n.enabled);
}

/**
 * Parse the History controls from a /api/sync body. Reads the fixed
 * top-level fields (historyRpcEndpoint / historyCacheEnabled /
 * historyMode); a nested `history` record carrying the same names is
 * accepted as a fallback. Every field is optional and validated — a
 * missing, mistyped or non-http(s) value falls back to the default,
 * never to a crash or a blank History screen.
 */
export function parseHistorySettings(body: unknown): HistorySettings {
  if (!isRecord(body)) return { ...DEFAULT_HISTORY_SETTINGS };
  const nested = isRecord(body.history) ? body.history : {};
  const pick = (key: string): unknown => (body[key] !== undefined ? body[key] : nested[key]);
  const endpointRaw = pick('historyRpcEndpoint');
  const endpoint =
    typeof endpointRaw === 'string' && /^https?:\/\//i.test(endpointRaw.trim())
      ? endpointRaw.trim()
      : null;
  const modeRaw = pick('historyMode');
  const mode: HistoryMode =
    modeRaw === 'local' || modeRaw === 'onchain' || modeRaw === 'both' ? modeRaw : 'both';
  return {
    rpcEndpoint: endpoint,
    cacheEnabled: asBool(pick('historyCacheEnabled'), true),
    mode,
  };
}

/** Last-seen tombstones / disabled ids, for the API-down fallback. */
export interface PersistedAdminChainState {
  deletedIds: string[];
  disabledIds: string[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function asNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function asString(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function asBool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : typeof v === 'number' ? v === 1 : fallback;
}

function parseFeeConfig(v: unknown): AdminFeeConfig | null {
  if (!isRecord(v)) return null;
  const autoSellFeePct = asNumber(v.autoSellFeePct);
  const minLockUsd = asNumber(v.minLockUsd);
  const maxLockUsd = asNumber(v.maxLockUsd);
  const defaultPenaltyPct = asNumber(v.defaultPenaltyPct);
  const twapMinutes = asNumber(v.twapMinutes);
  const defaultSlippagePct = asNumber(v.defaultSlippagePct);
  if (
    autoSellFeePct === null || minLockUsd === null || maxLockUsd === null ||
    defaultPenaltyPct === null || twapMinutes === null || defaultSlippagePct === null ||
    typeof v.trailingStopOptions !== 'string'
  ) {
    return null;
  }
  const dest = v.penaltyDestination;
  return {
    autoSellFeePct,
    minLockUsd,
    maxLockUsd,
    defaultPenaltyPct,
    twapMinutes,
    trailingStopOptions: v.trailingStopOptions,
    defaultSlippagePct,
    penaltyDestination: dest === 'burn' || dest === 'relock' ? dest : 'treasury',
    // Newer fields (2026-11-27): older published configs lack them, so
    // they fall back to the app defaults instead of failing the parse.
    breakCoolingOffHours: asNumber(v.breakCoolingOffHours) ?? VAULT_DEFAULTS.breakCoolingOffHours,
    guardianBreakDelayHours: asNumber(v.guardianBreakDelayHours) ?? VAULT_DEFAULTS.guardianBreakDelayHours,
    maxPriceImpactPct: asNumber(v.maxPriceImpactPct) ?? VAULT_DEFAULTS.maxPriceImpactBps / 100,
  };
}

function parseAnnouncement(v: unknown): AdminAnnouncement | null {
  if (!isRecord(v)) return null;
  const id = asNumber(v.id);
  const title = asString(v.title);
  const message = asString(v.message);
  if (id === null || title === null || message === null) return null;
  return {
    id,
    title,
    message,
    audience: asString(v.audience) ?? 'all',
    expires_at: asString(v.expires_at),
    created_at: asString(v.created_at) ?? '',
  };
}

function parseToken(v: unknown): AdminTokenEntry | null {
  if (!isRecord(v)) return null;
  const id = asNumber(v.id);
  const symbol = asString(v.symbol);
  // Server rows use snake_case (chain_id / logo_url / sort_order);
  // a persisted last-good payload carries the parsed camelCase
  // spellings (chainId / logoUrl / sortOrder) — accept both so a
  // re-parsed cached payload keeps its tokens.
  const chainId = asString(v.chain_id) ?? asString(v.chainId);
  const address = asString(v.address);
  const decimals = asNumber(v.decimals);
  if (id === null || symbol === null || chainId === null || address === null || decimals === null) return null;
  return {
    id,
    symbol,
    chainId,
    address,
    decimals,
    verified: asBool(v.verified, false),
    featured: asBool(v.featured, false),
    logoUrl: asString(v.logo_url) ?? asString(v.logoUrl),
    sortOrder: asNumber(v.sort_order) ?? asNumber(v.sortOrder) ?? 0,
    // Defensive: worker 1 adds `hidden` to the sync payload; until it
    // lands (or for a persisted payload saved before it) the field is
    // absent and defaults to false — the token stays visible.
    hidden: asBool(v.hidden, false),
  };
}

function parseAppConfig(v: unknown): AdminAppConfig | null {
  if (!isRecord(v)) return null;
  const version = asString(v.version);
  // Server shape: { version, payload: {...}, signatureValid, publishedAt }.
  // Persisted last-good shape: the parsed config itself, flat
  // ({ version, minAppVersion, forceUpgrade, flags, ... }) — the
  // payload IS the record in that case. Accept both.
  const payload = isRecord(v.payload) ? v.payload : isRecord(v.flags) ? v : null;
  if (version === null || payload === null) return null;
  const flags = isRecord(payload.flags) ? payload.flags : {};
  return {
    version,
    minAppVersion: asString(payload.minAppVersion) ?? '',
    forceUpgrade: asBool(payload.forceUpgrade, false),
    flags: {
      bullLockAutoSell: asBool(flags.bullLockAutoSell, true),
      trailingStop: asBool(flags.trailingStop, true),
      yieldWhileLocked: asBool(flags.yieldWhileLocked, false),
      groupLocks: asBool(flags.groupLocks, false),
    },
    signatureValid: asBool(v.signatureValid, false),
    publishedAt: asString(v.publishedAt) ?? '',
  };
}

function parseMaintenance(v: unknown): MaintenanceState {
  if (!isRecord(v)) return MAINTENANCE_OFF;
  return {
    enabled: asBool(v.enabled, false),
    message: asString(v.message) ?? '',
    scope: v.scope === 'all' ? 'all' : 'wallet',
    updatedAt: asString(v.updatedAt) ?? asString(v.updated_at),
  };
}

/** Latest published app release (null when none published yet). The
 *  version must be present; notes / url / force fall back to null /
 *  null / false so an older server shape still parses. */
function parseAppUpdate(v: unknown): AppUpdate | null {
  if (!isRecord(v)) return null;
  const version = asString(v.version);
  if (!version) return null;
  return {
    version,
    notes: asString(v.notes),
    url: asString(v.url),
    force: asBool(v.force, false),
  };
}

/**
 * Parse a GET /api/sync body. Returns null when the shape is wrong —
 * the caller then keeps its last-known state.
 */
export function parseAdminSync(body: unknown): AdminSyncData | null {
  if (!isRecord(body)) return null;
  const version = asNumber(body.version);
  if (version === null || !Array.isArray(body.chains)) return null;
  const chains = (body.chains as unknown[]).filter(
    (r): r is AdminChainRow => isRecord(r) && typeof r.id === 'string',
  );
  const deletedIds = Array.isArray(body.deletedIds)
    ? (body.deletedIds as unknown[]).filter((x): x is string => typeof x === 'string')
    : [];
  return {
    version,
    chains,
    deletedIds,
    fees: parseFeeConfig(body.fees),
    feeVersion: asNumber(body.feeVersion),
    announcements: Array.isArray(body.announcements)
      ? (body.announcements as unknown[]).map(parseAnnouncement).filter((a): a is AdminAnnouncement => a !== null)
      : [],
    config: parseAppConfig(body.config),
    tokens: Array.isArray(body.tokens)
      ? (body.tokens as unknown[]).map(parseToken).filter((t): t is AdminTokenEntry => t !== null)
      : [],
    maintenance: parseMaintenance(body.maintenance),
    networkMode: body.networkMode === 'mainnet' ? 'mainnet' : body.networkMode === 'testnet' ? 'testnet' : null,
    history: parseHistorySettings(body),
    rpcNodes: parseRpcNodes(body),
    appUpdate: parseAppUpdate(body.appUpdate),
    // ARC gate (Circle tokens): missing fields parse as OFF, so a
    // payload from before the admin shipped the control never lists ARC.
    circleArc: parseCircleArcGate(body),
    // USYC yield gate (Circle wallet): missing fields parse as OFF,
    // so a payload from before the admin shipped the control never
    // shows the yield section.
    circleUsycYield: parseCircleUsycYieldGate(body),
    // Circle product switches (Circle Products page): missing fields
    // parse as all-on (USYC yield / ARC keep their OFF defaults), so
    // a payload from before the admin shipped them never hides a
    // product the user already has.
    circleProducts: parseCircleProducts(body),
  };
}

export async function loadPersistedAdminChainState(): Promise<PersistedAdminChainState> {
  const read = async (key: string): Promise<string[]> => {
    try {
      const raw = await kvGet(key);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };
  return { deletedIds: await read(DELETED_CHAINS_KEY), disabledIds: await read(DISABLED_CHAINS_KEY) };
}

/** Last-seen admin network mode, for restarts while the API is down. */
export async function loadPersistedNetworkMode(): Promise<NetworkMode> {
  try {
    const raw = await kvGet(NETWORK_MODE_KEY);
    return raw === 'mainnet' ? 'mainnet' : raw === 'testnet' ? 'testnet' : null;
  } catch {
    return null;
  }
}

/** Last-good full sync payload, or null when none was ever saved or
 *  the stored payload no longer parses. The payload is re-validated
 *  through parseAdminSync, so a corrupt or partial stored value can
 *  never become live state. */
export async function loadLastGoodSync(): Promise<AdminSyncData | null> {
  try {
    const raw = await kvGet(LAST_GOOD_SYNC_KEY);
    if (!raw) return null;
    return parseAdminSync(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

async function persistAdminChainState(data: AdminSyncData): Promise<void> {
  const disabledIds = data.chains
    .filter((r) => r.active === 0 || r.active === false)
    .map((r) => r.id);
  try {
    await kvSet(DELETED_CHAINS_KEY, JSON.stringify(data.deletedIds));
    await kvSet(DISABLED_CHAINS_KEY, JSON.stringify(disabledIds));
    await kvSet(SYNC_VERSION_KEY, String(data.version));
    await kvSet(NETWORK_MODE_KEY, data.networkMode ?? '');
    // Full last-good payload: chains, fees, tokens, announcements,
    // config, maintenance and network mode — not just tombstones.
    // A failed sync re-applies this instead of bare built-ins.
    await kvSet(LAST_GOOD_SYNC_KEY, JSON.stringify(data));
  } catch {
    // Persistence is best-effort; the in-memory state still applies.
  }
}

let inflight: Promise<AdminSyncData | null> | null = null;

/**
 * Fetch GET /api/sync. Returns the parsed payload on success, or null on
 * ANY failure (offline, timeout, non-200, bad JSON, wrong shape). Never
 * throws. Only concurrent duplicate calls share one request — there is
 * deliberately no time-based cache: every poll hits the server.
 */
export async function fetchAdminSync(): Promise<AdminSyncData | null> {
  if (inflight) return inflight;
  const run = (async (): Promise<AdminSyncData | null> => {
    const url = `${getAdminApiBase()}/api/sync`;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
      let res: Response;
      try {
        res = await fetch(url, { signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) return null;
      const data = parseAdminSync(await res.json());
      if (data) await persistAdminChainState(data);
      return data;
    } catch {
      return null;
    }
  })();
  inflight = run;
  try {
    return await run;
  } finally {
    inflight = null;
  }
}

/** Test escape hatch for the in-flight dedup. */
export function clearAdminSyncCache(): void {
  inflight = null;
}

// ---------------------------------------------------------------------------
// Effective values: admin value when published, honest local default when not.
// ---------------------------------------------------------------------------

/** Local defaults, used ONLY when the admin has never published fees. */
export const DEFAULT_FEE_CONFIG: AdminFeeConfig = {
  autoSellFeePct: VAULT_DEFAULTS.autoSellFeeBps / 100,
  minLockUsd: 10,
  maxLockUsd: 100000,
  defaultPenaltyPct: 5,
  twapMinutes: 30,
  trailingStopOptions: 'Off, 10%, 15%, 20%',
  defaultSlippagePct: VAULT_DEFAULTS.slippageBps / 100,
  penaltyDestination: 'treasury',
  breakCoolingOffHours: VAULT_DEFAULTS.breakCoolingOffHours,
  guardianBreakDelayHours: VAULT_DEFAULTS.guardianBreakDelayHours,
  maxPriceImpactPct: VAULT_DEFAULTS.maxPriceImpactBps / 100,
};

export interface EffectiveFees {
  fees: AdminFeeConfig;
  /** 'admin' = published by the admin (this is live); 'default' = the admin
   *  has never published fees, so the wallet uses its local defaults and
   *  must SAY so in the UI. */
  source: 'admin' | 'default';
  version: number | null;
}

export function resolveEffectiveFees(adminFees: AdminFeeConfig | null, feeVersion: number | null): EffectiveFees {
  if (adminFees) return { fees: adminFees, source: 'admin', version: feeVersion };
  return { fees: DEFAULT_FEE_CONFIG, source: 'default', version: null };
}

/** Announcements for one chain: audience 'all' or the chain's own slug. */
export function visibleAnnouncements(all: AdminAnnouncement[], chainId: string): AdminAnnouncement[] {
  return all.filter((a) => a.audience === 'all' || a.audience === chainId);
}

/** Registry lookup: the token the user is about to import, if registered. */
export function findRegistryToken(
  tokens: AdminTokenEntry[],
  chainId: string,
  address: string,
): AdminTokenEntry | null {
  const want = address.trim().toLowerCase();
  return tokens.find((t) => t.chainId === chainId && t.address.trim().toLowerCase() === want) ?? null;
}

/** True when the registry has a HIDDEN row for this address on this
 *  chain — registry-hidden wins over every display path (and over a
 *  discovered row for the same address). Pure, unit-tested. */
export function isRegistryTokenHidden(
  tokens: AdminTokenEntry[],
  chainId: string,
  address: string,
): boolean {
  return findRegistryToken(tokens, chainId, address)?.hidden === true;
}

/** `chainId:address` keys for every hidden registry row — the shape
 *  list filters compare against (same key format as the local hidden
 *  set in lib/importToken.ts). Pure, unit-tested. */
export function registryHiddenKeys(tokens: AdminTokenEntry[]): Set<string> {
  const out = new Set<string>();
  for (const t of tokens) {
    if (t.hidden) out.add(`${t.chainId}:${t.address.trim().toLowerCase()}`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Maintenance Mode
// ---------------------------------------------------------------------------

/** Any enabled maintenance blocks signing — the user must never be able
 *  to sign a transaction while maintenance is on, in either scope. */
export function maintenanceBlocksSigning(m: MaintenanceState): boolean {
  return m.enabled;
}

/** Scope 'all' additionally blocks the whole wallet behind a full
 *  maintenance screen; scope 'wallet' shows a banner and blocks on-chain
 *  actions while still allowing browsing. */
export function maintenanceBlocksApp(m: MaintenanceState): boolean {
  return m.enabled && m.scope === 'all';
}

/** "1.2.3" < "2.0.0" — for the force-upgrade flag in the signed config. */
export function isVersionBelow(have: string, minimum: string): boolean {
  const parse = (s: string): number[] => s.split('.').map((p) => Number(p) || 0);
  const a = parse(have);
  const b = parse(minimum);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x < y) return true;
    if (x > y) return false;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Network mode (admin-controlled testnet / mainnet switch)
// ---------------------------------------------------------------------------

export function modeLabel(mode: NetworkMode): string {
  return mode === 'mainnet' ? 'Mainnet' : mode === 'testnet' ? 'Testnet' : 'All networks';
}

/** True when the chain is a testnet chain (explicit flag, else status). */
export function isTestnetChain(c: ChainConfig): boolean {
  return c.testnet === true || (c.testnet === undefined && c.status === 'testnet');
}

/**
 * Arc Mainnet ('arc-mainnet', 5042) and an Arc testnet served by the
 * admin are TWO separate picker entries, each with its own id, chain
 * id and RPC (2026-11-27: the user asked for individual switching).
 * They must never share an id: every balance / history / signing read
 * re-resolves the chain by id (see lib/chains.ts getChain), so a
 * shared id made mainnet reads silently hit the wrong RPC — testnet
 * tokens showed on Mainnet and mainnet-only tokens (STX) were
 * dropped as unreadable. A testnet entry exists only when the admin
 * serves it; the built-in registry is mainnet-only. The admin
 * network_mode still filters the list, but within the allowed set
 * the user picks either Arc variant freely.
 */
export function filterChainsByMode(chains: ChainConfig[], mode: NetworkMode): ChainConfig[] {
  if (mode === null) return [...chains];
  const wantTestnet = mode === 'testnet';
  return chains.filter((c) => isTestnetChain(c) === wantTestnet);
}

/**
 * The chain the wallet should move to when the mode becomes `mode`, or
 * null when the current chain already fits (no switch needed). Prefers
 * the current chain's pair (arc ↔ arc-mainnet), then the default chain
 * of the new mode, then the first active chain of the new mode.
 */
export function pickChainForMode(
  chains: ChainConfig[],
  current: ChainConfig,
  mode: NetworkMode,
): ChainConfig | null {
  // Usable only: a mode flip must never land the user on a
  // coming-soon chain (shown in the picker, disabled, never
  // selectable) — it falls through to the pair/default/first usable
  // chain instead. A coming-soon current chain therefore also moves.
  const visible = filterChainsByMode(chains, mode).filter(isChainUsable);
  // Each Arc variant has its own id, so the fit check compares the
  // current chain directly: a mainnet entry only fits mainnet mode,
  // a testnet entry (served by the admin) only fits testnet mode.
  if (
    visible.some(
      (c) => c.id === current.id && c.chainId === current.chainId && c.testnet === current.testnet,
    )
  ) {
    return null;
  }
  const pairId = current.pairedChainId;
  const pair = pairId ? visible.find((c) => c.id === pairId) : undefined;
  if (pair) return pair;
  return visible.find((c) => c.isDefault) ?? visible[0] ?? null;
}

export interface ModeChangeDecision {
  /** True when the switch must wait for the in-progress transaction. */
  deferred: boolean;
  /** Chain to switch to now (null = stay on the current chain). */
  chain: ChainConfig | null;
  /** Notice to show the user, or null when nothing changed. */
  notice: string | null;
}

/**
 * Pure decision for a mode flip, used by AppContext and unit-tested.
 *
 * - Same mode as now: nothing to do.
 * - A transaction is in progress (signing modal open): DEFER. The mode
 *   is not applied and the chain is not switched; the caller stores the
 *   pending mode and applies it when the transaction finishes or is
 *   cancelled. The user is never switched mid-transaction.
 * - Otherwise: apply now and move to the pair/default chain of the new
 *   mode when the current chain does not fit.
 *
 * The switch is silent: notice is always null. The app never tells the
 * user about the admin, the mode source, or how the switch works — the
 * network simply changes (the picker and the Testnet/Mainnet badge show
 * the new state).
 *
 * Safety guard: switching mode never deploys anything and never bypasses
 * the mainnet gate — on a mainnet chain with no vault, locks/swaps still
 * refuse honestly (see lib/vault.ts resolveVaultAddress).
 */
export function resolveModeChange(args: {
  currentMode: NetworkMode;
  nextMode: NetworkMode;
  transactionActive: boolean;
  chains: ChainConfig[];
  currentChain: ChainConfig;
}): ModeChangeDecision {
  if (args.nextMode === args.currentMode) return { deferred: false, chain: null, notice: null };
  if (args.transactionActive) return { deferred: true, chain: null, notice: null };
  const chain = pickChainForMode(args.chains, args.currentChain, args.nextMode);
  return { deferred: false, chain, notice: null };
}

/** Merge helper for the API-down path: built-ins minus persisted
 *  tombstones, with persisted disabled ids forced off. */
export function mergeWithPersistedState(
  builtIn: ChainConfig[],
  persisted: PersistedAdminChainState,
): ReturnType<typeof mergeAdminChains> {
  return mergeAdminChains(builtIn, null, {
    deletedIds: persisted.deletedIds,
    disabledIds: persisted.disabledIds,
  });
}
