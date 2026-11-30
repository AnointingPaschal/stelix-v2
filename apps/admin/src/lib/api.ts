// API client — every call hits a live Workers + D1 endpoint. There is no
// sample data and no fallback: a failed request throws with the server's
// message, and pages render a real empty state or an honest error instead of
// invented figures.
import type {
  AuditEntry, AuditRun, Chain, CircleArcSettings, CircleAuthMethods, CircleCredentialsUpdate, CircleProducts, CircleSignInCredentialsAdmin, CircleUsycYieldSettings, ExternalAudit, FeeConfig, HistorySettings, KeeperRun, LaunchContributionRow, LaunchRow, LockRow, RpcNode,
} from './types'

/** Re-exported so pages import their types from the API client (the
 *  established pattern — e.g. `import { api, type CircleConfigStatus }`). */
export type { CircleProducts, CircleSignInCredentialsAdmin, CircleCredentialsUpdate } from './types'

async function live<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: 'same-origin', ...init })
  if (r.status === 401) {
    if (window.location.pathname !== '/') window.location.href = '/'
    throw new Error('Session expired — sign in again.')
  }
  let body: { error?: string; message?: string } & Record<string, unknown> = {}
  try { body = (await r.json()) as typeof body } catch { /* non-JSON error */ }
  if (!r.ok) throw new Error(body.error ?? body.message ?? `Request failed: ${r.status}`)
  return body as unknown as T
}

const post = <T,>(path: string, data?: unknown): Promise<T> =>
  live<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  })

type ChainRow = {
  id: string; name: string; chain_id: number; rpc_urls: string; explorer_url: string
  native_token: string; native_decimals?: number | null
  stablecoin: string; stablecoin_address: string; stablecoin_decimals?: number | null
  gas_token?: string | null; dex_router: string; vault_address: string | null
  launchpad_address?: string | null; token_factory_address?: string | null
  status: Chain['status']; is_default: number
  is_testnet?: number | null; active?: number | null; paired_chain_id?: string | null
  coming_soon?: number | null
}
type KeeperRow = { id: number; started_at: string; chain_id: string; locks_checked: number; triggers: number; executed: number; retried: number; failed: number; status: KeeperRun['status'] }
type AuditRow = { id: number; created_at: string; actor: string; action: string; detail: string | null }
type TokenRow = { id: number; symbol: string; chain_id: string; address: string; decimals: number; verified: number; featured: number; sort_order?: number | null; name?: string | null; logo_url?: string | null; hidden?: number | null }
type LockDbRow = { id: string; chain_id: string; owner: string; token_address: string; token_symbol: string; amount_raw: string; status: string; unlock_time: string | null }

const mapChain = (c: ChainRow): Chain => ({
  id: c.id, name: c.name, chainId: c.chain_id, rpcUrls: c.rpc_urls ? c.rpc_urls.split(',').map((s) => s.trim()).filter(Boolean) : [],
  explorerUrl: c.explorer_url, nativeToken: c.native_token,
  nativeDecimals: typeof c.native_decimals === 'number' ? c.native_decimals : c.id === 'arc' ? 6 : c.id === 'solana' ? 9 : 18,
  stablecoin: c.stablecoin,
  stablecoinAddress: c.stablecoin_address ?? '',
  stablecoinDecimals: typeof c.stablecoin_decimals === 'number' ? c.stablecoin_decimals : 6,
  gasToken: c.gas_token ?? c.native_token,
  dexRouter: c.dex_router ?? '',
  vaultAddress: c.vault_address, launchpadAddress: c.launchpad_address ?? null,
  tokenFactoryAddress: c.token_factory_address ?? null,
  status: c.status, isDefault: c.is_default === 1,
  isTestnet: typeof c.is_testnet === 'number' ? c.is_testnet === 1 : c.status === 'testnet',
  active: typeof c.active === 'number' ? c.active === 1 : true,
  comingSoon: typeof c.coming_soon === 'number' ? c.coming_soon === 1 : false,
  pairedChainId: c.paired_chain_id ?? null,
})
const mapKeeper = (r: KeeperRow): KeeperRun => ({
  id: String(r.id), startedAt: r.started_at, chain: r.chain_id, locksChecked: r.locks_checked,
  triggers: r.triggers, executed: r.executed, retried: r.retried, failed: r.failed, status: r.status,
})
const mapAudit = (a: AuditRow): AuditEntry => ({ id: String(a.id), at: a.created_at, actor: a.actor, action: a.action, detail: a.detail ?? '' })
type LaunchDbRow = {
  id: number; sale_id: number | null; chain_id: string; seller: string; token_address: string;
  token_symbol: string; token_name: string; token_decimals: number; logo_url: string | null;
  price_per_token: string; soft_cap: string; hard_cap: string; raised: string; tokens_sold: string;
  contributors: number; start_time: number; end_time: number; liquidity_lock_bps: number;
  tokens_for_sale: string; status: string; finalized: number; approval_status: string;
  liquidity_manager: string | null; liquidity_released: number; tx_hash: string | null; created_at: string
}
type LaunchContributionDbRow = { id: number; launch_id: number; contributor: string; amount: string; tx_hash: string | null; created_at: string }

const mapLaunch = (l: LaunchDbRow): LaunchRow => ({
  id: l.id, saleId: l.sale_id, chain: l.chain_id, seller: l.seller, tokenAddress: l.token_address,
  tokenSymbol: l.token_symbol, tokenName: l.token_name, tokenDecimals: l.token_decimals, logoUrl: l.logo_url,
  pricePerToken: l.price_per_token, softCap: l.soft_cap, hardCap: l.hard_cap, raised: l.raised,
  tokensSold: l.tokens_sold, contributors: l.contributors, startTime: l.start_time, endTime: l.end_time,
  liquidityLockBps: l.liquidity_lock_bps, tokensForSale: l.tokens_for_sale,
  status: (l.status as LaunchRow['status']) ?? 'Active', finalized: l.finalized === 1,
  approvalStatus: (l.approval_status as LaunchRow['approvalStatus']) ?? 'pending',
  liquidityManager: l.liquidity_manager, liquidityReleased: l.liquidity_released === 1,
  txHash: l.tx_hash, createdAt: l.created_at,
})
const mapLaunchContribution = (c: LaunchContributionDbRow): LaunchContributionRow => ({
  id: c.id, launchId: c.launch_id, contributor: c.contributor, amount: c.amount, txHash: c.tx_hash, createdAt: c.created_at,
})

export interface LaunchesFeed {
  launches: LaunchRow[]
  launchpadAddress: string | null
  factoryAddress: string | null
  /** Launchpad + factory addresses per chain (the Contracts cards). */
  chains: { id: string; launchpadAddress: string | null; factoryAddress: string | null }[]
  liquidityManager: string | null
  note: string
}

const mapLock = (l: LockDbRow): LockRow => ({
  id: l.id, owner: l.owner, chain: l.chain_id, token: l.token_symbol || l.token_address,
  amount: l.amount_raw, target: '', status: (l.status as LockRow['status']) ?? 'Active', unlockDate: l.unlock_time ?? '',
})

export interface DashboardData {
  tvlByChain: { chain: string; chainId: string; vault: string | null; tvlUsd: number | null; note: string }[]
  totalTvlUsd: number
  activeLocks: number
  autoSells: number
  autoSellVolumeUsd: number
  keeperHealth: string
  keeperLastRunAt: string | null
  keeperMinutesSinceLastRun: number | null
  keeperFailedRuns24h: number
  configVersion: string
}

export interface KeeperStatus {
  paused: boolean
  keeperAddress: string | null
  updatedAt: string | null
  keeperLive: boolean
  keeperWorkerUrl: string | null
  lastRun: KeeperRow | null
  failedRuns24h: number
  balances: { chain: string; balanceRaw: string; balance: string }[]
}

export interface CompileResult {
  ok: boolean
  sourceHash: string
  compiler: string
  bytecodeHash: string | null
  deployedBytes: number | null
  withinSizeLimit: number
  warnings: string[]
  status: string
  matchesArtifact: boolean
}

export interface DeployPrepare {
  ok: boolean
  chain: string
  env: string
  params: Record<string, unknown>
  deployCommand: string
  note: string
  rpcUrl: string
}

export interface DeployVerify {
  ok: boolean
  chain: string
  address: string
  codePresent: boolean
  codeLength: number
  sourceVerified: boolean
  explorerChecked: boolean
  note: string
  explorerUrl: string
}

export interface AuditGate {
  automated: { latestRun: AuditRun | null; pass: boolean; openCriticalHigh: number }
  external: { audits: ExternalAudit[]; pass: boolean }
  gatePass: boolean
  note: string
}

export interface CircleConfigStatus {
  configured: boolean
  appIdConfigured: boolean
  apiKeyConfigured: boolean
  /** Where the effective Circle key comes from: a key named `circle`
   *  saved on the API Keys page ('stored'), or the CIRCLE_API_KEY
   *  Pages secret ('secret'). Null when no key is set anywhere. */
  apiKeySource: 'stored' | 'secret' | null
  arcTestnet: boolean
  appIdMasked: string | null
  circleReachable: boolean | null
  circleAppIdMatches: boolean | null
  circleError: string | null
  vaultDeployed: boolean
  /** Sign-in methods switched on to mirror Circle Console (PIN only
   *  until the admin enables more). The wallet renders only these. */
  authMethods: CircleAuthMethods
  /** Sign-in credentials the admin saved (Circle page → Sign-in
   *  credentials). Public identifiers + a presence map for the
   *  secrets — never a secret value. */
  credentials?: CircleSignInCredentialsAdmin
  note: string
}

/** One admin-managed API key. The VALUE is never returned — only the
 *  name and a masked hint (see src/lib/apiKeys.ts). */
export interface ApiKeyRow {
  id: number
  name: string
  hint: string
  updatedAt: string
  updatedBy: string
}

/** STX/USDC pool on Arc Mainnet, read live from the Uniswap V3
 *  factory + pool contracts. `exists` is false (and the price fields
 *  null) until liquidity is added — STX has no DEX pool today. */
export interface PoolStatus {
  ok: boolean
  chain: string
  /** The STX token, resolved at runtime from the Token Registry (or
   *  the latest STX launch record) — never hardcoded. Nulls until the
   *  new STX token is deployed and registered. */
  stx: { address: string | null; decimals: number | null; source: 'registry' | 'launchpad' | null }
  usdc: { address: string; decimals: number }
  factory: string
  factoryVerified: boolean
  poolAddress: string | null
  exists: boolean
  token0: string | null
  token1: string | null
  tick: number | null
  priceUsdcPerStx: string | null
  priceStxPerUsdc: string | null
  liquidityRaw: string | null
  explorerUrl: string | null
  checkedAt: string
  note: string
}

export interface MultisigRow {
  id: number
  /** Always 'evm' now: one multisig for all EVM chains (2026-11-27).
   *  Legacy per-chain rows were retagged by migration 0011. */
  chainId: string
  /** The ONE EVM chain the Safe was verified on at confirm time, or
   *  null until it is deployed + verified. */
  verifiedChainId: string | null
  label: string | null
  owners: string[]
  threshold: number
  saltNonce: string
  status: 'prepared' | 'deployed'
  predictedAddress: string | null
  safeAddress: string | null
  deployTxHash: string | null
  factoryAddress: string
  singletonAddress: string
  safeVersion: string
  createdBy: string
  createdAt: string
  deployedAt: string | null
}

type MultisigDbRow = {
  id: number; chain_id: string; verified_chain_id?: string | null; label: string | null; owners_json: string; threshold: number
  salt_nonce: string; status: MultisigRow['status']; predicted_address: string | null
  safe_address: string | null; deploy_tx_hash: string | null; factory_address: string
  singleton_address: string; safe_version: string; created_by: string; created_at: string
  deployed_at: string | null
}

const mapMultisig = (r: MultisigDbRow): MultisigRow => {
  let owners: string[] = []
  try { owners = JSON.parse(r.owners_json) as string[] } catch { owners = [] }
  return {
    id: r.id, chainId: r.chain_id, verifiedChainId: r.verified_chain_id ?? null, label: r.label, owners, threshold: r.threshold,
    saltNonce: r.salt_nonce, status: r.status, predictedAddress: r.predicted_address,
    safeAddress: r.safe_address, deployTxHash: r.deploy_tx_hash,
    factoryAddress: r.factory_address, singletonAddress: r.singleton_address,
    safeVersion: r.safe_version, createdBy: r.created_by, createdAt: r.created_at,
    deployedAt: r.deployed_at,
  }
}

export interface ChainCreateData {
  id: string; name: string; chainId: number; rpcUrls: string | string[]; explorerUrl: string
  nativeToken: string; nativeDecimals?: number
  stablecoin: string; stablecoinAddress?: string; stablecoinDecimals?: number
  gasToken?: string; dexRouter?: string; vaultAddress?: string | null
  status: Chain['status']; isTestnet?: boolean; active?: boolean
  pairedChainId?: string | null; isDefault?: boolean
}

const patchJson = async <T,>(path: string, data: unknown): Promise<T> => {
  const r = await fetch(path, {
    method: 'PATCH', credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  })
  if (!r.ok) {
    const body = (await r.json().catch(() => ({}))) as { error?: string }
    throw new Error(body.error ?? `Update failed: ${r.status}`)
  }
  return r.json() as Promise<T>
}

const putJson = async <T,>(path: string, data: unknown): Promise<T> => {
  const r = await fetch(path, {
    method: 'PUT', credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  })
  if (!r.ok) {
    const body = (await r.json().catch(() => ({}))) as { error?: string }
    throw new Error(body.error ?? `Update failed: ${r.status}`)
  }
  return r.json() as Promise<T>
}

/** One admin push broadcast, snake_case as the Worker returns it. */
export interface NotificationRow {
  id: number
  title: string
  body: string
  target_type: 'all' | 'wallet' | 'chain'
  target_value: string | null
  status: string
  sent_count: number
  failed_count: number
  created_at: string
  sent_at: string | null
  created_by: string
}

export interface SendNotificationResult {
  ok: boolean
  id: number | null
  status: 'sent' | 'partial' | 'failed'
  sentCount: number
  failedCount: number
  totalDevices: number
  disabledTokens: number
  note?: string
}

/** One registered device. `expo_push_token` is TRUNCATED (first 8 +
 *  last 4 characters) and `wallet_address` is shortened — a full push
 *  token is never returned and must never be displayed. */
export interface PushDeviceRow {
  id: number
  platform: string
  wallet_address: string | null
  expo_push_token: string
  enabled: number
  app_version: string | null
  last_seen_at: string | null
  created_at: string
}

export interface DeployPresetRow {
  id: number; chain_id: string; env: 'testnet' | 'mainnet'; label: string
  owner: string; keeper: string; router: string; price_feed: string
  penalty_recipient: string; fee_recipient: string; auto_sell_fee_bps: number
  updated_by: string; updated_at: string
}

export const api = {
  async getDashboard(): Promise<DashboardData> {
    return live<DashboardData>('/api/admin/dashboard')
  },
  async getChains(): Promise<Chain[]> {
    const d = await live<{ chains: ChainRow[] }>('/api/chains')
    return d.chains.map(mapChain)
  },
  async createChain(data: ChainCreateData): Promise<{ ok: boolean; id: string }> {
    return post<{ ok: boolean; id: string }>('/api/admin/chains', data)
  },
  async updateChain(id: string, data: Record<string, unknown>): Promise<{ ok: boolean }> {
    return putJson<{ ok: boolean }>(`/api/admin/chains/${encodeURIComponent(id)}`, data)
  },
  /** Enable/disable a chain. Disabled chains disappear from the wallet
   *  picker/Discover/Swap on the next registry refresh — no app rebuild. */
  async setChainActive(id: string, active: boolean): Promise<{ ok: boolean; active: boolean }> {
    return patchJson<{ ok: boolean; active: boolean }>(`/api/admin/chains/${encodeURIComponent(id)}/active`, { active })
  },
  /** Mark a chain "coming soon" (or back to live). A coming-soon chain
   *  stays visible in the wallet picker with a badge, but disabled —
   *  it can never be selected or used. */
  async setChainComingSoon(id: string, comingSoon: boolean): Promise<{ ok: boolean; comingSoon: boolean }> {
    return patchJson<{ ok: boolean; comingSoon: boolean }>(`/api/admin/chains/${encodeURIComponent(id)}/coming-soon`, { comingSoon })
  },
  /** Delete a chain. Refused (409) when it is the default, has a vault
   *  deployed, has a recorded deployment, or still has registered tokens.
   *  A deleted chain is tombstoned, so the wallet removes it on its next
   *  sync and can never resurrect it from its built-in fallback. */
  async deleteChain(id: string): Promise<{ ok: boolean; id: string; deleted: boolean }> {
    const r = await fetch(`/api/admin/chains/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' })
    if (!r.ok) {
      const body = (await r.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error ?? `Delete failed: ${r.status}`)
    }
    return r.json() as Promise<{ ok: boolean; id: string; deleted: boolean }>
  },
  /** Global testnet/mainnet mode the wallet follows (null = never set,
   *  wallet shows all networks). Flipping it never deploys a vault or
   *  bypasses the mainnet gate. */
  async getNetworkMode(): Promise<{ networkMode: 'testnet' | 'mainnet' | null }> {
    return live('/api/admin/network-mode')
  },
  async setNetworkMode(mode: 'testnet' | 'mainnet' | null): Promise<{ ok: boolean; networkMode: 'testnet' | 'mainnet' | null }> {
    return post('/api/admin/network-mode', { mode })
  },
  /** History + Discover source settings (Chain Manager card). Served to
   *  the wallet in /api/sync as smcDaoWallet / historyRpcEndpoint /
   *  historyCacheEnabled / historyMode. Save accepts a partial update;
   *  null/blank clears the SMC DAO wallet or the RPC endpoint. */
  async getHistorySettings(): Promise<HistorySettings> {
    return live<HistorySettings>('/api/admin/history-settings')
  },
  async saveHistorySettings(data: Partial<HistorySettings>): Promise<HistorySettings> {
    return post<HistorySettings>('/api/admin/history-settings', data)
  },
  async getMaintenance(): Promise<{ maintenance: { enabled: boolean; message: string; scope: 'all' | 'wallet'; updatedAt: string | null } }> {
    return live('/api/admin/maintenance')
  },
  async setMaintenance(data: { enabled: boolean; message: string; scope: 'all' | 'wallet' }): Promise<{ ok: boolean; maintenance: { enabled: boolean; message: string; scope: 'all' | 'wallet'; updatedAt: string | null } }> {
    return post('/api/admin/maintenance', data)
  },
  async getTokens(): Promise<{ id: number; symbol: string; chain: string; address: string; decimals: number; verified: boolean; featured: boolean; sortOrder: number; name: string | null; logoUrl: string | null; hidden: boolean }[]> {
    const d = await live<{ tokens: TokenRow[] }>('/api/admin/tokens')
    return d.tokens.map((t) => ({ id: t.id, symbol: t.symbol, chain: t.chain_id, address: t.address, decimals: t.decimals, verified: t.verified === 1, featured: t.featured === 1, sortOrder: typeof t.sort_order === 'number' ? t.sort_order : 0, name: t.name ?? null, logoUrl: t.logo_url ?? null, hidden: t.hidden === 1 }))
  },
  async reorderTokens(chainId: string, ids: number[]): Promise<{ ok: boolean }> {
    return post('/api/admin/tokens/order', { chainId, ids })
  },
  // ---- Cyber Defense ----
  async getSecurityEvents(limit = 200): Promise<{ events: { id: number; category: string; status: string; ip: string; country: string; user_agent: string; method: string; path: string; detail: string; created_at: string }[] }> {
    return live(`/api/admin/security-events?limit=${limit}`)
  },
  async getSecurityBlocks(): Promise<{ blocks: { id: number; ip: string; reason: string; blocked_by: string; expires_at: string | null; created_at: string }[] }> {
    return live('/api/admin/security-blocks')
  },
  async blockIp(ip: string, reason: string, minutes: number | null): Promise<{ ok: boolean }> {
    return post('/api/admin/security-blocks', { ip, reason, minutes })
  },
  async unblockIp(id: number): Promise<{ ok: boolean }> {
    const r = await fetch(`/api/admin/security-blocks?id=${id}`, { method: 'DELETE', credentials: 'same-origin' })
    if (!r.ok) throw new Error(`Unblock failed: ${r.status}`)
    return r.json() as Promise<{ ok: boolean }>
  },
  async getSecurityAudit(): Promise<{ checks: { id: string; label: string; status: 'pass' | 'warn' | 'fail'; detail: string }[] }> {
    return live('/api/admin/security-audit')
  },
  async getLoginBrake(): Promise<{ failuresLast10Min: number; slowingAt: number; pauseAt: number; state: 'cool' | 'slowing' | 'paused' }> {
    return live('/api/admin/login-brake')
  },
  async getContractWatch(): Promise<{ contracts: { chainId: string; address: string; kind: string; env: string; hasCode: boolean | null; codeNote: string; recentTxCount: number | null; lastTxAt: string | null; txNote: string; checkedAt: string }[] }> {
    return live('/api/admin/contract-watch')
  },
  async searchTokens(q: string, chain?: string): Promise<{ tokens: { symbol: string; name: string; chain: string; address: string; priceUsd: number | null; dex: string; pairUrl: string | null; source: string }[]; source: string }> {
    const params = new URLSearchParams({ q })
    if (chain) params.set('chain', chain)
    return live(`/api/admin/tokens/search?${params.toString()}`)
  },
  async addToken(data: { symbol: string; chainId: string; address: string; decimals: number; verified?: boolean; featured?: boolean }): Promise<{ ok: boolean; id: number | null }> {
    return post('/api/admin/tokens', data)
  },
  async removeToken(id: number): Promise<{ ok: boolean }> {
    const r = await fetch(`/api/admin/tokens?id=${id}`, { method: 'DELETE', credentials: 'same-origin' })
    if (!r.ok) throw new Error(`Remove failed: ${r.status}`)
    return r.json() as Promise<{ ok: boolean }>
  },
  async getKeeperRuns(): Promise<KeeperRun[]> {
    const d = await live<{ runs: KeeperRow[] }>('/api/keeper/runs')
    return d.runs.map(mapKeeper)
  },
  async getKeeperStatus(): Promise<KeeperStatus> {
    return live<KeeperStatus>('/api/admin/keeper/status')
  },
  async keeperRunNow(): Promise<{ ok: boolean; live: boolean; message?: string; keeper?: unknown }> {
    return post('/api/admin/keeper/run-now', {})
  },
  async keeperPause(paused: boolean, keeperAddress?: string | null): Promise<{ ok: boolean; paused: boolean }> {
    return post('/api/admin/keeper/pause', { paused, keeperAddress: keeperAddress ?? undefined })
  },
  async getLocks(): Promise<LockRow[]> {
    const d = await live<{ locks: LockDbRow[] }>('/api/admin/locks')
    return d.locks.map(mapLock)
  },
  async getLaunches(): Promise<LaunchesFeed> {
    const d = await live<{ launches: LaunchDbRow[]; launchpadAddress: string | null; factoryAddress: string | null; chains?: { id: string; launchpadAddress: string | null; factoryAddress: string | null }[]; liquidityManager: string | null; note: string }>('/api/admin/launches')
    return { launches: d.launches.map(mapLaunch), launchpadAddress: d.launchpadAddress, factoryAddress: d.factoryAddress, chains: d.chains ?? [], liquidityManager: d.liquidityManager, note: d.note }
  },
  /** Upload a launch logo image (file, not a link). Returns the short
   *  https URL that goes on-chain as the token's logoURI and into the
   *  token registry — the logo shows wherever the address is imported. */
  async uploadLaunchLogo(file: File): Promise<{ ok: boolean; key: string; url: string }> {
    const form = new FormData()
    form.append('file', file)
    const r = await fetch('/api/admin/launches/logo', { method: 'POST', credentials: 'same-origin', body: form })
    if (r.status === 401) {
      if (window.location.pathname !== '/') window.location.href = '/'
      throw new Error('Session expired — sign in again.')
    }
    const body = (await r.json().catch(() => ({}))) as { error?: string; key?: string; url?: string }
    if (!r.ok) throw new Error(body.error ?? `Upload failed: ${r.status}`)
    return { ok: true, key: body.key ?? '', url: body.url ?? '' }
  },
  async registerLaunch(data: {
    chainId?: string; saleId?: number | null; seller: string; tokenAddress: string; tokenSymbol: string;
    tokenName?: string; tokenDecimals?: number; logoUrl?: string | null; pricePerToken: string;
    softCap: string; hardCap: string; tokensForSale: string; startTime: number; endTime: number;
    liquidityLockBps?: number; txHash?: string | null
  }): Promise<{ ok: boolean; id: number | null }> {
    return post('/api/admin/launches', data)
  },
  async setLaunchApproval(id: number, approvalStatus: LaunchRow['approvalStatus']): Promise<{ ok: boolean }> {
    const r = await fetch(`/api/admin/launches/${id}`, {
      method: 'PATCH', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ approvalStatus }),
    })
    if (!r.ok) {
      const body = (await r.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error ?? `Update failed: ${r.status}`)
    }
    return r.json() as Promise<{ ok: boolean }>
  },
  async updateLaunch(id: number, data: Record<string, unknown>): Promise<{ ok: boolean }> {
    const r = await fetch(`/api/admin/launches/${id}`, {
      method: 'PATCH', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
    if (!r.ok) {
      const body = (await r.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error ?? `Update failed: ${r.status}`)
    }
    return r.json() as Promise<{ ok: boolean }>
  },
  // ---- BEGIN: Launch terms edit (Launchpad page Edit button) ----
  // A second worker (tokens page) will append its own endpoint after this
  // block — keep additions inside clearly delimited blocks.
  /** Update a launch's sale terms (price, caps, tokens for sale, sale
   *  window, liquidity lock). All money values are plain digit strings
   *  (micro-USDC / token smallest units) — never floats or scientific
   *  notation; see src/lib/launchTerms.ts. confirmTermsChange is required
   *  by the server when the launch already has contributions and the sale
   *  dates or liquidity lock are being changed. */
  async updateLaunchTerms(id: number, data: {
    pricePerToken?: string; softCap?: string; hardCap?: string; tokensForSale?: string;
    startTime?: number; endTime?: number; liquidityLockBps?: number; confirmTermsChange?: boolean
  }): Promise<{ ok: boolean }> {
    const r = await fetch(`/api/admin/launches/${id}`, {
      method: 'PATCH', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
    if (!r.ok) {
      const body = (await r.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error ?? `Update failed: ${r.status}`)
    }
    return r.json() as Promise<{ ok: boolean }>
  },
  // ---- END: Launch terms edit ----
  // ---- BEGIN: Token registry edit (Tokens page Edit button) ----
  /** Update a token's registry display only: display name, display
   *  symbol, verified, featured, sort order, logo and hidden. Address, chain
   *  and decimals are on-chain truth and are never sent — the server
   *  rejects them if present. Sort order is a plain non-negative
   *  integer; the logo is empty (clear it) or a valid https URL, e.g.
   *  the URL returned by uploadLaunchLogo. Hidden only hides the token
   *  from the app's My Assets — it stays in the registry. */
  async updateToken(id: number, data: {
    displayName?: string | null; displaySymbol?: string; verified?: boolean;
    featured?: boolean; sortOrder?: number; logoUrl?: string | null; hidden?: boolean | number
  }): Promise<{ ok: boolean }> {
    const r = await fetch(`/api/admin/tokens/${id}`, {
      method: 'PATCH', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
    if (!r.ok) {
      const body = (await r.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error ?? `Update failed: ${r.status}`)
    }
    return r.json() as Promise<{ ok: boolean }>
  },
  // ---- END: Token registry edit ----
  async getLaunchContributions(launchId: number): Promise<LaunchContributionRow[]> {
    const d = await live<{ contributions: LaunchContributionDbRow[] }>(`/api/admin/launches/${launchId}/contributions`)
    return d.contributions.map(mapLaunchContribution)
  },
  async recordLaunchContribution(launchId: number, data: { contributor: string; amount: string; txHash?: string | null }): Promise<{ ok: boolean; id: number | null }> {
    return post(`/api/admin/launches/${launchId}/contributions`, data)
  },
  async getAudit(): Promise<AuditEntry[]> {
    const d = await live<{ audit: AuditRow[] }>('/api/admin/audit')
    return d.audit.map(mapAudit)
  },
  async getFees(): Promise<{ fees: FeeConfig | null; version?: number; publishedBy?: string; publishedAt?: string; note?: string }> {
    return live('/api/admin/fees')
  },
  async saveFees(fees: FeeConfig): Promise<{ ok: boolean; version: number; fees: FeeConfig }> {
    return post('/api/admin/fees', fees)
  },
  async getFeeHistory(): Promise<{ history: { id: number; version: number; payload_json: string; published_by: string; created_at: string }[] }> {
    return live('/api/admin/fees/history')
  },
  // ---- API Keys (migration 0021) ----
  /** Values are never returned — only names + masked hints. Saving a
   *  key encrypts it server-side; saving again under the same name
   *  replaces it. Name the key `circle` to override the Circle API
   *  key (stored key wins over the CIRCLE_API_KEY Pages secret). */
  async getApiKeys(): Promise<ApiKeyRow[]> {
    const d = await live<{ keys: { id: number; name: string; hint: string; updated_at: string; updated_by: string }[] }>('/api/admin/api-keys')
    return d.keys.map((k) => ({ id: k.id, name: k.name, hint: k.hint, updatedAt: k.updated_at, updatedBy: k.updated_by }))
  },
  async saveApiKey(name: string, value: string): Promise<{ ok: boolean; name: string; hint: string }> {
    return post('/api/admin/api-keys', { name, value })
  },
  async deleteApiKey(id: number): Promise<{ ok: boolean }> {
    const r = await fetch(`/api/admin/api-keys?id=${id}`, { method: 'DELETE', credentials: 'same-origin' })
    if (!r.ok) throw new Error(`Delete failed: ${r.status}`)
    return r.json() as Promise<{ ok: boolean }>
  },
  // ---- Stelix Pool (STX/USDC on Arc Mainnet) ----
  async getPool(): Promise<PoolStatus> {
    return live<PoolStatus>('/api/admin/pool')
  },
  async getAnnouncements(): Promise<{ announcements: { id: number; title: string; message: string; audience: string; expires_at: string | null; created_at: string }[] }> {
    return live('/api/admin/announcements')
  },
  async publishAnnouncement(data: { title: string; message: string; audience: string; expiresAt?: string | null }): Promise<{ ok: boolean; id: number | null }> {
    return post('/api/admin/announcements', data)
  },
  /** App releases — the latest published row is served to the wallet in
   *  /api/sync as `appUpdate` and shown as an update prompt. force =
   *  users cannot dismiss the prompt. */
  async getReleases(): Promise<{ releases: { id: number; version: string; notes: string | null; url: string | null; force: number; created_at: string }[] }> {
    return live('/api/admin/releases')
  },
  async publishRelease(data: { version: string; notes?: string | null; url: string; force: boolean }): Promise<{ ok: boolean; id: number | null }> {
    return post('/api/admin/releases', data)
  },
  /** Edit a published release in place — only the fields sent change. */
  async updateRelease(id: number, data: { version?: string; notes?: string | null; url?: string; force?: boolean }): Promise<{ ok: boolean }> {
    return patchJson(`/api/admin/releases/${id}`, data)
  },
  /** Delete a release. Deleting the live one makes /api/sync serve
   *  appUpdate: null ("no release") on the next sync — no stale
   *  version is ever served. */
  async deleteRelease(id: number): Promise<{ ok: boolean }> {
    const r = await fetch(`/api/admin/releases/${id}`, { method: 'DELETE', credentials: 'same-origin' })
    if (!r.ok) throw new Error(`Delete failed: ${r.status}`)
    return r.json() as Promise<{ ok: boolean }>
  },
  /** RPC nodes — admin-managed endpoints per chain, tried in order by
   *  the wallet when it fetches on-chain history. GET serves every
   *  node (enabled and disabled); /api/sync serves only the enabled
   *  ones. New nodes go last for their chain; move swaps the order. */
  async getNodes(): Promise<{ nodes: RpcNode[] }> {
    return live('/api/admin/nodes')
  },
  async createNode(data: { chainId: string; url: string; label?: string | null }): Promise<{ ok: boolean; id: number | null }> {
    return post('/api/admin/nodes', data)
  },
  async updateNode(id: number, data: { url?: string; label?: string | null; enabled?: boolean; move?: 'up' | 'down' }): Promise<{ ok: boolean }> {
    return patchJson(`/api/admin/nodes/${id}`, data)
  },
  async deleteNode(id: number): Promise<{ ok: boolean }> {
    const r = await fetch(`/api/admin/nodes/${id}`, { method: 'DELETE', credentials: 'same-origin' })
    if (!r.ok) {
      const body = (await r.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error ?? `Delete failed: ${r.status}`)
    }
    return r.json() as Promise<{ ok: boolean }>
  },
  async deleteAnnouncement(id: number): Promise<{ ok: boolean }> {
    const r = await fetch(`/api/admin/announcements?id=${id}`, { method: 'DELETE', credentials: 'same-origin' })
    if (!r.ok) throw new Error(`Delete failed: ${r.status}`)
    return r.json() as Promise<{ ok: boolean }>
  },
  async getConfig(): Promise<{ config: { version: string; payload: Record<string, unknown> | null; signature: string | null; publishedBy: string; publishedAt: string } | null; note?: string }> {
    return live('/api/admin/config')
  },
  async publishConfig(data: { minAppVersion: string; forceUpgrade: boolean; flags: Record<string, boolean> }): Promise<{ ok: boolean; version: string; payload: unknown; signature: string }> {
    return post('/api/admin/config', data)
  },
  async getPublicConfig(): Promise<{ config: { version: string; payload: unknown; signature: string | null; signatureValid: boolean; publishedAt: string } | null; note?: string }> {
    return live('/api/config')
  },
  async supportLookup(q: string): Promise<Record<string, unknown>> {
    return live(`/api/support?q=${encodeURIComponent(q)}`)
  },
  async compile(source: string): Promise<CompileResult> {
    return post('/api/admin/compile', { source })
  },
  async getLatestCompile(): Promise<{ job: Record<string, unknown> | null; artifactSourceHash: string; artifactBytecodeHash: string }> {
    return live('/api/admin/compile/latest')
  },
  async deployPrepare(params: Record<string, unknown>): Promise<DeployPrepare> {
    return post('/api/admin/deploy/prepare', params)
  },
  async deployVerify(chainId: string, address: string): Promise<DeployVerify> {
    return post('/api/admin/deploy/verify', { chainId, address })
  },
  async deployRegister(params: Record<string, unknown>): Promise<{ ok: boolean; chain: string; address: string; verificationStatus: string; note: string; explorerUrl: string }> {
    return post('/api/admin/deploy/register', params)
  },
  async getDeployments(): Promise<{ deployments: { id: number; chain_id: string; address: string; tx_hash: string | null; compiler_version: string; verification_status: string; env: string; created_at: string }[] }> {
    return live('/api/admin/deployments')
  },
  /** Deploy presets — saved constructor values, one per (chain, env),
   *  pulled into Contract Studio so the 7 fields are never re-typed. */
  async getDeployPresets(): Promise<DeployPresetRow[]> {
    const d = await live<{ presets: DeployPresetRow[] }>('/api/admin/deploy-presets')
    return d.presets
  },
  async saveDeployPreset(data: { chainId: string; env: 'testnet' | 'mainnet'; label?: string; owner?: string; keeper?: string; router?: string; priceFeed?: string; penaltyRecipient?: string; feeRecipient?: string; autoSellFeeBps?: number }): Promise<{ ok: boolean }> {
    return post('/api/admin/deploy-presets', data)
  },
  async deleteDeployPreset(chainId: string, env: 'testnet' | 'mainnet'): Promise<{ ok: boolean }> {
    const r = await fetch(`/api/admin/deploy-presets?chainId=${encodeURIComponent(chainId)}&env=${env}`, { method: 'DELETE', credentials: 'same-origin' })
    if (!r.ok) {
      const body = (await r.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error ?? `Delete failed: ${r.status}`)
    }
    return r.json() as Promise<{ ok: boolean }>
  },
  async attestSmoke(chainId: string, note: string): Promise<{ ok: boolean }> {
    return post('/api/admin/deploy/gate/attest', { chainId, kind: 'smoke', note })
  },
  /** Mainnet gate bypass — makes the gate optional. Default off. */
  async getGateBypass(): Promise<{ bypassed: boolean }> {
    return live('/api/admin/gate-bypass')
  },
  async setGateBypass(bypassed: boolean): Promise<{ ok: boolean; bypassed: boolean }> {
    return post('/api/admin/gate-bypass', { bypassed })
  },
  async runContractAudit(source: string): Promise<{ ok: boolean; runId: number | null; sourceHash: string; compiler: string; verdict: string; counts: Record<string, number>; openCriticalHigh: number; findings: AuditRun['findings'] }> {
    return post('/api/admin/audit/run', { source })
  },
  async getAuditRuns(): Promise<{ runs: AuditRun[] }> {
    return live('/api/admin/audit/runs')
  },
  async getAuditRun(id: number): Promise<{ run: AuditRun }> {
    return live(`/api/admin/audit/runs/${id}`)
  },
  async setFindingStatus(runId: number, findingId: string, status: string): Promise<{ ok: boolean; verdict: string; openCriticalHigh: number; findings: AuditRun['findings'] }> {
    const r = await fetch(`/api/admin/audit/runs/${runId}`, {
      method: 'PATCH', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ findingId, status }),
    })
    if (!r.ok) {
      const body = (await r.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error ?? `Update failed: ${r.status}`)
    }
    return r.json() as Promise<{ ok: boolean; verdict: string; openCriticalHigh: number; findings: AuditRun['findings'] }>
  },
  async getExternalAudits(): Promise<{ audits: ExternalAudit[] }> {
    return live('/api/admin/audit/external')
  },
  async recordExternalAudit(data: { auditor: string; auditDate: string; scope: string; verdict: string; reportUrl?: string | null; reportRef?: string | null }): Promise<{ ok: boolean; id: number | null }> {
    return post('/api/admin/audit/external', data)
  },
  async deleteExternalAudit(id: number): Promise<{ ok: boolean }> {
    const r = await fetch(`/api/admin/audit/external?id=${id}`, { method: 'DELETE', credentials: 'same-origin' })
    if (!r.ok) throw new Error(`Delete failed: ${r.status}`)
    return r.json() as Promise<{ ok: boolean }>
  },
  async getAuditGate(): Promise<AuditGate> {
    return live('/api/admin/audit/gate')
  },
  /** Circle User-Controlled Wallets (Arc only, EOA first). The config
   *  response never contains the API key or the full App ID — only a
   *  masked App ID prefix. Challenge creation returns a challengeId the
   *  mobile SDK executes; no user token is ever returned here. */
  async getCircleConfig(): Promise<CircleConfigStatus> {
    return live('/api/circle/config')
  },
  async saveCircleAppId(appId: string): Promise<{ ok: boolean; appIdMasked: string | null }> {
    return post('/api/admin/circle-config', { appId })
  },
  /** ARC token gate (Circle Wallets page): the switch + the official
   *  ARC contract address. The wallet lists ARC only when the switch
   *  is on and a valid address is saved. */
  async getCircleArcSettings(): Promise<CircleArcSettings> {
    return live('/api/admin/circle-arc')
  },
  async saveCircleArcSettings(data: Partial<CircleArcSettings>): Promise<CircleArcSettings> {
    return post('/api/admin/circle-arc', data)
  },
  /** USYC yield gate (Circle Wallets page): the single switch. On
   *  reveals the yield section in the Circle wallet; the section
   *  itself reports USYC as unavailable (no yield, no subscribe /
   *  redeem flow). */
  async getCircleUsycYieldSettings(): Promise<CircleUsycYieldSettings> {
    return live('/api/admin/circle-usyc-yield')
  },
  async saveCircleUsycYieldSettings(data: Partial<CircleUsycYieldSettings>): Promise<CircleUsycYieldSettings> {
    return post('/api/admin/circle-usyc-yield', data)
  },
  /** Sign-in methods (Circle Wallets page): PIN + Google / Apple /
   *  Facebook / email OTP. These flags mirror what is enabled in
   *  Circle Console — they are set by hand, never probed. The wallet
   *  renders only the methods switched on here. */
  async getCircleAuthMethods(): Promise<CircleAuthMethods> {
    return live('/api/admin/circle-auth')
  },
  async saveCircleAuthMethods(data: Partial<CircleAuthMethods>): Promise<CircleAuthMethods> {
    return post('/api/admin/circle-auth', data)
  },
  /** Circle product switches (Circle Products page): Gateway,
   *  CCTP/Bridge, EURC, cirBTC, USYC yield, ARC token, social login.
   *  USYC yield / ARC / social login reuse their existing flags —
   *  this endpoint writes through to those same keys, never a second
   *  copy. The wallet hides / disables a switched-off product within
   *  ~45s. */
  async getCircleProducts(): Promise<CircleProducts> {
    return live('/api/admin/circle-products')
  },
  async saveCircleProducts(data: Partial<CircleProducts>): Promise<CircleProducts> {
    return post('/api/admin/circle-products', data)
  },
  /** Circle sign-in credentials (Circle Wallets page): public
   *  identifiers + a presence map for the secrets — secret values are
   *  never returned. Saving a secret encrypts it server-side (the
   *  api_keys store); sending a public field as null clears it. */
  async getCircleCredentials(): Promise<CircleSignInCredentialsAdmin> {
    return live('/api/admin/circle-credentials')
  },
  async saveCircleCredentials(data: CircleCredentialsUpdate): Promise<CircleSignInCredentialsAdmin> {
    return post('/api/admin/circle-credentials', data)
  },
  async getMultisigs(): Promise<MultisigRow[]> {
    const d = await live<{ multisigs: MultisigDbRow[] }>('/api/admin/multisigs')
    return d.multisigs.map(mapMultisig)
  },
  async createMultisig(data: { label?: string | null; owners: string[]; threshold: number; saltNonce?: string; predictedAddress?: string | null; chainId?: string }): Promise<{ ok: boolean; id: number | null }> {
    return post('/api/admin/multisigs', data)
  },
  async setMultisigPredicted(id: number, predictedAddress: string): Promise<{ ok: boolean; predictedAddress: string }> {
    return post(`/api/admin/multisigs/${id}/predicted`, { predictedAddress })
  },
  async confirmMultisig(id: number, safeAddress: string, txHash?: string | null): Promise<{ ok: boolean; safeAddress: string; chain: string; verifiedChainId?: string | null; threshold: number; owners: string[] }> {
    return post(`/api/admin/multisigs/${id}/confirm`, { safeAddress, txHash: txHash ?? undefined })
  },
  async deleteMultisig(id: number): Promise<{ ok: boolean }> {
    const r = await fetch(`/api/admin/multisigs/${id}`, { method: 'DELETE', credentials: 'same-origin' })
    if (!r.ok) {
      const body = (await r.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error ?? `Delete failed: ${r.status}`)
    }
    return r.json() as Promise<{ ok: boolean }>
  },
  async getBackup(): Promise<Record<string, unknown>> {
    return live('/api/admin/backup')
  },
  // ---- BEGIN: Push notifications (migration 0024) ----
  // One row per admin broadcast, snake_case as the Worker returns it.
  async getNotifications(): Promise<NotificationRow[]> {
    const d = await live<{ notifications: NotificationRow[] }>('/api/admin/notifications')
    return d.notifications
  },
  /** Send a push to all devices, one wallet, or a chain. The server
   *  enforces title ≤ 100 and body ≤ 500 characters. Chain targeting
   *  currently reaches all enabled devices (see CHAIN_TARGET_CAVEAT in
   *  src/lib/notifications.ts) — the page says so before sending. */
  async sendNotification(data: { title: string; body: string; targetType: 'all' | 'wallet' | 'chain'; targetValue?: string }): Promise<SendNotificationResult> {
    return post<SendNotificationResult>('/api/admin/notifications/send', data)
  },
  /** Registered devices. Push tokens arrive TRUNCATED (first 8 + last
   *  4) and wallet addresses shortened — a full token is never returned
   *  and must never be displayed. */
  async getPushDevices(): Promise<PushDeviceRow[]> {
    const d = await live<{ devices: PushDeviceRow[] }>('/api/admin/push/devices')
    return d.devices
  },
  /** Flip one device's push on/off (POST /api/admin/push/devices/:id/enabled). */
  async setPushDeviceEnabled(id: number, enabled: boolean): Promise<{ ok: boolean; id: number; enabled: number }> {
    return post<{ ok: boolean; id: number; enabled: number }>(`/api/admin/push/devices/${id}/enabled`, { enabled: enabled ? 1 : 0 })
  },
  // ---- END: Push notifications ----
  async getSession(): Promise<{ authenticated: boolean; email?: string }> {
    const r = await fetch('/api/admin/session', { credentials: 'same-origin' })
    if (!r.ok) return { authenticated: false }
    return r.json()
  },
  async logout() {
    await fetch('/api/admin/logout', { method: 'POST', credentials: 'same-origin' })
  },
  async changePassword(currentPassword: string, newPassword: string): Promise<{ ok: boolean }> {
    return post('/api/admin/change-password', { currentPassword, newPassword })
  },
}
