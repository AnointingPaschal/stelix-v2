// Stelix 2.0 Admin — Workers API (Cloudflare Pages, advanced mode _worker.js).
// Serves the admin portal SPA and the mobile app's signed config + announcements.
// D1 binding: DB (see wrangler.toml). ASSETS binding is provided automatically
// by Pages advanced mode. All data is live: D1 rows and on-chain RPC reads.
// There is no sample data anywhere in this API — empty tables return empty
// lists / zero counts with an explicit note, never invented figures.
//
// AUTH (owner-only): POST /api/admin/login checks email + PBKDF2-SHA256
// password hash server-side, with per-IP rate limiting (5 failures -> 15 min
// lock) and an audit_log entry. The hash lives in D1 admin_auth once the
// password is changed from the admin (POST /api/admin/change-password);
// until then the ADMIN_PASSWORD_HASH Pages secret is the fallback.
// On success it sets an HttpOnly signed session cookie (HMAC-SHA256 with
// ADMIN_SESSION_SECRET, 8h) carrying a session version: changing the password
// bumps admin_auth.session_version, which invalidates every existing session.
// All /api/admin/*, /api/keeper/runs
// and /api/support require it. /api/health, /api/config, /api/announcements,
// /api/launches, /api/chains, /api/fees, /api/tokens, /api/maintenance and
// /api/sync stay public: config is signed and served to
// the app; announcements are the public in-app banner feed; launches is the
// public approved-launch feed for the mobile Launchpad tab; chains is the
// public chain registry the wallet reads (GET only — every chain write
// stays behind the admin session); fees/tokens/maintenance are the public
// read feeds the wallet polls; /api/sync is the single polling endpoint
// that returns all of them plus a monotonic sync version (see bumpSync).
// No secrets in code: password hash, session secret, config signing secret,
// keeper run key, explorer key and the Circle API key are Pages/Worker
// secrets (see wrangler.toml). The Circle App ID is public and is stored
// in D1 circle_config (POST /api/admin/circle-config), never as a secret.
// A key named `circle` saved on the API Keys page (migration 0021,
// AES-GCM encrypted with a key derived from CONFIG_SIGNING_SECRET)
// takes precedence over the CIRCLE_API_KEY Pages secret for Circle calls.
//
// CIRCLE (User-Controlled Wallets, Arc only, EOA first): the Worker is a
// proxy for api.circle.com under /v1/w3s/. POST /api/circle/users creates
// the Circle user, POST /api/circle/session mints a fresh 60-minute
// userToken + encryptionKey for that user, POST /api/circle/challenges
// creates a challenge the mobile SDK executes (sdk.execute(challengeId),
// user approves with PIN), GET /api/circle/wallets lists a user's wallets,
// GET /api/circle/transactions/:id reads transaction status, GET
// /api/circle/config reports setup status (masked App ID only, never the
// key) plus the admin-set `authMethods` flags, POST /api/admin/circle-config
// saves the public App ID. Social / email sign-in (Item 3): POST
// /api/circle/device-token/social and POST /api/circle/device-token/email
// mint the device token the SDK needs for performLogin / verifyOTP, POST
// /api/circle/session/refresh re-issues a login session before its 14-day
// userToken expires, and challenges + wallet listing also accept the
// login session's userToken directly (token path) — social/email users
// have no pre-registered external userId, so there is no mapping to look
// up; the token itself identifies the user to Circle. POST
// /api/admin/circle-auth saves the authMethods flags. The
// /api/circle/* routes are PUBLIC to the mobile wallet (no admin
// session): the PIN path is keyed by the device's unguessable UUID userId ->
// circle_users mapping, and executing any challenge still needs the
// user's approval in the SDK on their own device. Only
// /api/admin/circle-config and /api/admin/circle-auth need an admin
// session. The backend never holds a user key share and never signs:
// challenge calls mint a short-lived user token with POST
// /v1/w3s/users/token (PIN path) or reuse the login session's token
// (social/email path), use it once in memory, and return only the
// challengeId. executeContract challenges are allowlisted (registered
// StelixVault, Arc USDC approve to a vault or the Gateway deposit
// contract, or a deposit on the Gateway deposit contract) — see
// isAllowedCircleExecuteContract in lib/circle.ts.
//
// REALTIME (live polling, NOT push): there is no websocket channel.
// The wallet polls GET /api/sync every ~45s, on foreground, on network-
// picker open and on pull-to-refresh, and re-applies state only when the
// `version` changes. Push notifications are separate: the wallet
// registers its Expo token at POST /api/push/register (migration 0024)
// and the admin broadcasts from POST /api/admin/notifications/send,
// which the Worker sends server-side to the Expo Push API. Every admin write below calls bumpSync() so an edit
// is visible within one poll interval. Deleted chains are tombstoned in
// `deleted_chains` and returned as `deletedIds`, so the wallet never
// resurrects a deleted chain from its built-in fallback — even when the
// API is down, the wallet keeps the tombstones it last saw in local
// storage (see apps/mobile/src/lib/adminSync.ts).
//
// CONTRACT STUDIO: the Worker never holds a deployer key and never broadcasts
// a deploy. POST /api/admin/deploy/prepare validates constructor args and
// returns the exact Foundry command to run locally; POST
// /api/admin/deploy/register verifies on-chain code (eth_getCode) and explorer
// source status, checks the source hash against the compiled artifact
// (solc 0.8.24, scripts/compile.mjs), then writes the deployment + vault
// address to D1. Mainnet registration is gated in the Worker: passing
// automated audit (zero open critical/high) OR a recorded passing independent
// audit, a verified testnet deployment on the same chain, a recorded
// small-value smoke-test attestation, and the typed confirmation phrase.
// The gate is optional when the admin turns it off (admin_settings key
// 'mainnet_gate_bypass', migration 0016): prepare / register then skip the
// gate checks, but on-chain code verification still runs and every
// bypassed deploy is audit-logged.
import { runStaticAudit, sha256Hex, type AuditFinding } from '../lib/auditCheck'
import { API_KEY_CIRCLE_NAME, decryptApiKeyValue, deriveApiKeyEncryptionKey, encryptApiKeyValue, maskApiKeyHint, validateApiKeyName } from '../lib/apiKeys'
import { validateFeePayload, type FeeConfig } from '../lib/fees'
import { HISTORY_SETTING_KEYS, parseHistorySettings, validateHistorySettingsInput, type HistorySettings } from '../lib/historySettings'
import { parseRpcNodeRow, validateRpcNodeInput, validateRpcNodePatch, type RpcNodeRow } from '../lib/rpcNodes'
import { CIRCLE_ARC_SETTING_KEYS, CIRCLE_USYC_YIELD_SETTING_KEYS, parseCircleArcSettings, parseCircleUsycYieldSettings, validateCircleArcSettingsInput, validateCircleUsycYieldSettingsInput, type CircleArcSettings, type CircleUsycYieldSettings } from '../lib/circleTokens'
import { CIRCLE_PRODUCT_SETTING_KEYS, parseCircleProducts, validateCircleProductsInput, type CircleProducts } from '../lib/circleProducts'
import { CIRCLE_CRED_FACEBOOK_CLIENT_TOKEN_KEY, CIRCLE_CRED_SMTP_PASSWORD_KEY, CIRCLE_CREDENTIAL_SETTING_KEYS, parseCircleSignInCredentialsAdmin, validateCircleCredentialsInput, type CircleSignInCredentialsAdmin } from '../lib/circleCredentials'
import { requiredTokensForSale, smallestToWhole, tokensCoverHardCap } from '../lib/launchTerms'
import { isValidLogoUrl, normalizeDisplayName, normalizeDisplaySymbol, parseHidden, parseSortOrder } from '../lib/tokenEdit'
import { decodePoolAddress, decodeSlot0, decodeUint128, getPoolCalldata, poolPrices, STX_USDC_FEE_TIER, UNISWAP_V3_FACTORY_ARC_MAINNET } from '../lib/pool'
import { buildCircleChallengeRequest, CIRCLE_API_BASE, CIRCLE_AUTH_METHOD_KEYS, isAllowedCircleExecuteContract, isValidCircleAppId, maskAppId, parseCircleAuthMethods, parseCircleDeviceToken, parseCircleError, parseCircleRefreshedSession, validateCircleAuthMethodsInput, validateCircleChallengeInput, validateCircleDeviceTokenInput, validateCircleRefreshInput, type CircleAuthMethods } from '../lib/circle'
import { isAddress, isTxHash, mainnetConfirmPhrase, testnetChainIdFor, validateDeployParams } from '../lib/deployParams'
import { validateDeployPreset } from '../lib/deployPresets'
import { validateMultisigInput } from '../lib/multisig'
import { validateChainInput, type ChainInput } from '../lib/chainValidation'
import artifact from '../contracts/StelixVault.artifact.json'

export interface Env {
  DB: D1Database
  ASSETS: Fetcher
  ENVIRONMENT: string
  ADMIN_EMAIL: string
  ADMIN_PASSWORD_HASH: string
  ADMIN_SESSION_SECRET: string
  CONFIG_SIGNING_SECRET?: string
  KEEPER_WORKER_URL?: string
  KEEPER_RUN_KEY?: string
  EXPLORER_API_KEY?: string
  /** Circle W3S API key (Wrangler secret, never in code/git/D1). The
   *  Circle App ID is public and lives in D1 circle_config instead. */
  CIRCLE_API_KEY?: string
}

const SOLC_PINNED = '0.8.24'
const ARTIFACT_SOURCE_HASH = (artifact as { sourceHashes: Record<string, string> }).sourceHashes['StelixVault.sol'] as string
const ARTIFACT_BYTECODE_HASH = (artifact as { bytecodeHash: string }).bytecodeHash as string

const json = (data: unknown, status = 200, headers?: HeadersInit) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } })

const b64url = (bytes: Uint8Array) => {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const unb64url = (s: string) => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}
const timingSafeEqual = (a: Uint8Array, b: Uint8Array) => {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]
  return d === 0
}

async function hmac(key: string, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(data)))
}

async function makeSession(email: string, secret: string, version = 0): Promise<string> {
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ email, exp: Date.now() + 8 * 3600 * 1000, v: version })))
  const sig = b64url(await hmac(secret, payload))
  return `${payload}.${sig}`
}

async function readSession(req: Request, env: Env): Promise<string | null> {
  const cookie = req.headers.get('cookie') ?? ''
  const m = /(?:^|;\s*)stelix_admin=([^;]+)/.exec(cookie)
  if (!m) return null
  const [payload, sig] = m[1].split('.')
  if (!payload || !sig) return null
  const expected = b64url(await hmac(env.ADMIN_SESSION_SECRET, payload))
  if (!timingSafeEqual(new TextEncoder().encode(sig), new TextEncoder().encode(expected))) return null
  try {
    const { email, exp, v } = JSON.parse(new TextDecoder().decode(unb64url(payload)))
    if (typeof email !== 'string' || typeof exp !== 'number' || exp < Date.now()) return null
    // Tokens issued before the session version existed carry no v and count
    // as version 0. A password change bumps the stored version, so every
    // token from before the change stops working here.
    const tokenVersion = typeof v === 'number' ? v : 0
    if (tokenVersion !== (await getSessionVersion(env))) return null
    return email
  } catch {
    return null
  }
}

const sessionCookie = (token: string | null) =>
  token
    ? `stelix_admin=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=28800`
    : 'stelix_admin=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0'

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 4 || parts[0] !== 'pbkdf2-sha256') return false
  const iterations = parseInt(parts[1], 10)
  if (!Number.isFinite(iterations) || iterations < 10000) return false
  const salt = unb64url(parts[2])
  const expected = unb64url(parts[3])
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const derived = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, expected.length * 8))
  return timingSafeEqual(derived, expected)
}

// Cloudflare Workers' WebCrypto refuses PBKDF2 iteration counts above
// 100,000 ("Pbkdf2 failed: iteration counts above 100000 are not
// supported") — verified live 2026-11-27 with a probe Worker. 600,000
// works in Node and in the mobile app, but hashing a new admin password
// at 600k throws here and the change-password endpoint 500s. So new
// hashes use the strongest count this runtime allows: 100,000.
const PBKDF2_ITERATIONS = 100_000

// Hash a new admin password in exactly the format verifyPassword reads:
// pbkdf2-sha256$<iterations>$<b64url salt>$<b64url derived key>.
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(32))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const derived = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS }, key, 256))
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${b64url(salt)}$${b64url(derived)}`
}

// Effective admin password hash: the D1 row once the password has been
// changed from the admin, otherwise the ADMIN_PASSWORD_HASH Pages secret.
// A missing admin_auth table (migration not applied yet) falls back too.
async function getPasswordHash(env: Env): Promise<string> {
  try {
    const row = await env.DB.prepare('SELECT password_hash FROM admin_auth WHERE id = 1').first<{ password_hash: string | null }>()
    if (row?.password_hash) return row.password_hash
  } catch { /* fall through to the secret */ }
  return env.ADMIN_PASSWORD_HASH ?? ''
}

// Current session version: 0 until the first password change bumps it.
async function getSessionVersion(env: Env): Promise<number> {
  try {
    const row = await env.DB.prepare('SELECT session_version FROM admin_auth WHERE id = 1').first<{ session_version: number }>()
    return row?.session_version ?? 0
  } catch { return 0 }
}

const clientIp = (req: Request) => req.headers.get('cf-connecting-ip') ?? 'unknown'

async function audit(env: Env, actor: string | null, action: string, detail: string) {
  try {
    await env.DB.prepare('INSERT INTO audit_log (actor, action, detail) VALUES (?, ?, ?)').bind(actor ?? 'unknown', action, detail).run()
  } catch {
    // Audit failure must not break the request; the attempt itself is still gated.
  }
}

// ---- Cyber Defense (migration 0018) ----
// The Worker is the only server the whole system has: every admin page,
// every wallet sync, every public feed passes through here. So the attack
// feed lives here too — the Worker records security-relevant requests in
// security_events and refuses blocked IPs on every route. A Worker-level
// block cannot stop anyone calling the vault contracts directly on-chain;
// the contracts' own onlyOwner / onlyKeeper guards are the defense there.
// Logging never breaks a request: every write is best-effort.
export type SecurityStatus = 'blocked' | 'intercepted' | 'failed' | 'success'

async function logSecurityEvent(
  env: Env,
  req: Request | null,
  category: string,
  status: SecurityStatus,
  detail: string,
): Promise<void> {
  try {
    const ip = req ? clientIp(req) : 'unknown'
    const country = req ? (req.headers.get('cf-ipcountry') ?? '') : ''
    const ua = req ? (req.headers.get('user-agent') ?? '').slice(0, 200) : ''
    const method = req ? req.method : ''
    const path = req ? new URL(req.url).pathname : ''
    await env.DB.prepare(
      'INSERT INTO security_events (category, status, ip, country, user_agent, method, path, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(category, status, ip, country, ua, method, path, detail).run()
    // Keep the feed bounded: an attacker hammering a blocked IP would
    // otherwise grow the table without limit.
    await env.DB.prepare(
      'DELETE FROM security_events WHERE id NOT IN (SELECT id FROM security_events ORDER BY id DESC LIMIT 5000)',
    ).run()
  } catch {
    // The feed is observability, never a gate.
  }
}

async function isIpBlocked(env: Env, ip: string): Promise<boolean> {
  if (!ip || ip === 'unknown') return false
  try {
    const row = await env.DB.prepare(
      "SELECT 1 AS blocked FROM security_blocks WHERE ip = ? AND active = ? AND (expires_at IS NULL OR expires_at = '' OR datetime(expires_at) > datetime('now'))",
    ).bind(ip, 1).first<{ blocked: number }>()
    return !!row
  } catch {
    // Fail open: a missing table (migration not applied yet) must not
    // lock everyone out.
    return false
  }
}

async function blockIp(
  env: Env,
  ip: string,
  reason: string,
  blockedBy: string | null,
  minutes: number | null,
): Promise<void> {
  const expiresAt = minutes ? new Date(Date.now() + minutes * 60 * 1000).toISOString() : null
  await env.DB.prepare(
    `INSERT INTO security_blocks (ip, reason, blocked_by, expires_at, active) VALUES (?, ?, ?, ?, 1)
     ON CONFLICT(ip) DO UPDATE SET reason = excluded.reason, blocked_by = excluded.blocked_by, expires_at = excluded.expires_at, active = 1`,
  ).bind(ip, reason, blockedBy ?? '', expiresAt).run()
}

// ---- Global login brake (no new table; reads security_events) ----
// Per-IP lockouts stop one address. A rotating attacker gets a fresh
// address per attempt, so the brake counts failures ACROSS ALL IPs in a
// rolling 10-minute window instead:
//   >= 10 failures → every sign-in is slowed by 2s (the owner feels a
//     short pause during an attack; a brute-force slows to a crawl).
//   >= 25 failures → sign-in pauses entirely until the window slides
//     past the failures (at most ~10 minutes; no new failures can be
//     recorded while paused, so it always heals itself).
// The brake never deletes anything and never locks anyone out
// permanently — and a real owner almost never sees it (normal use is a
// handful of sign-ins a day).
export const LOGIN_BRAKE_SLOW_AT = 10
export const LOGIN_BRAKE_PAUSE_AT = 25
const LOGIN_BRAKE_WINDOW_MINUTES = 10

async function getLoginFailuresLastWindow(env: Env): Promise<number> {
  try {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM security_events WHERE category = ? AND datetime(created_at) > datetime('now', ?)",
    ).bind('login-failed', `-${LOGIN_BRAKE_WINDOW_MINUTES} minutes`).first<{ n: number }>()
    return row?.n ?? 0
  } catch {
    // Fail open: if the feed table is missing, the per-IP lockout below
    // still guards the login.
    return 0
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function getLoginBrakeState(env: Env): Promise<{ failures: number; state: 'cool' | 'slowing' | 'paused' }> {
  const failures = await getLoginFailuresLastWindow(env)
  const state = failures >= LOGIN_BRAKE_PAUSE_AT ? 'paused' : failures >= LOGIN_BRAKE_SLOW_AT ? 'slowing' : 'cool'
  return { failures, state }
}

// ---- Realtime sync version (migration 0007) ----
// Monotonic counter the wallet polls via GET /api/sync. Bumped on every
// admin write so an edit is visible within one poll interval. Best-effort:
// if the sync_state table does not exist yet (migration not applied), the
// write still succeeds and the version simply reads as 0.
async function getSyncVersion(env: Env): Promise<number> {
  try {
    const row = await env.DB.prepare('SELECT version FROM sync_state WHERE id = 1').first<{ version: number }>()
    return row?.version ?? 0
  } catch {
    return 0
  }
}

async function bumpSync(env: Env): Promise<number> {
  try {
    const row = await env.DB.prepare('SELECT version FROM sync_state WHERE id = 1').first<{ version: number }>()
    const next = (row?.version ?? 0) + 1
    if (row) {
      await env.DB.prepare('UPDATE sync_state SET version = ? WHERE id = ?').bind(next, 1).run()
    } else {
      await env.DB.prepare('INSERT INTO sync_state (id, version) VALUES (?, ?)').bind(1, next).run()
    }
    return next
  } catch {
    return 0
  }
}

async function getDeletedChainIds(env: Env): Promise<string[]> {
  try {
    const { results } = await env.DB.prepare('SELECT id FROM deleted_chains').all<{ id: string }>()
    return (results ?? []).map((r) => r.id)
  } catch {
    return []
  }
}

export interface MaintenanceState {
  enabled: boolean
  message: string
  scope: 'all' | 'wallet'
  updatedAt: string | null
}

/** Global testnet/mainnet mode (migration 0008). null = the admin has
 *  never chosen: the wallet shows all networks, exactly as before. */
export type NetworkMode = 'testnet' | 'mainnet' | null

async function getNetworkMode(env: Env): Promise<NetworkMode> {
  try {
    const row = await env.DB.prepare('SELECT mode FROM network_mode WHERE id = 1').first<{ mode: string | null }>()
    return row?.mode === 'mainnet' ? 'mainnet' : row?.mode === 'testnet' ? 'testnet' : null
  } catch {
    return null
  }
}

async function getMaintenanceState(env: Env): Promise<MaintenanceState> {
  try {
    const row = await env.DB.prepare('SELECT * FROM maintenance WHERE id = 1').first<{
      enabled: number
      message: string
      scope: string
      updated_at: string | null
    }>()
    if (!row) return { enabled: false, message: '', scope: 'wallet', updatedAt: null }
    return {
      enabled: row.enabled === 1,
      message: row.message ?? '',
      scope: row.scope === 'all' ? 'all' : 'wallet',
      updatedAt: row.updated_at ?? null,
    }
  } catch {
    return { enabled: false, message: '', scope: 'wallet', updatedAt: null }
  }
}

async function getLatestFees(env: Env): Promise<{ fees: FeeConfig | null; version: number | null; publishedBy: string | null; publishedAt: string | null }> {
  const row = await env.DB.prepare('SELECT * FROM fee_versions ORDER BY version DESC LIMIT 1').first<{
    version: number
    payload_json: string
    published_by: string
    created_at: string
  }>()
  if (!row) return { fees: null, version: null, publishedBy: null, publishedAt: null }
  let payload: FeeConfig | null = null
  try { payload = JSON.parse(row.payload_json) as FeeConfig } catch { payload = null }
  // The global fee recipient is also kept in admin_settings (written
  // by POST /api/admin/fees alongside the versioned config): it is the
  // value /api/sync serves as fees.feeRecipient, and it covers
  // published configs that predate the field (they carry no recipient).
  if (payload) {
    const recipient = await getSetting(env, 'fee_recipient')
    if (recipient) payload.feeRecipient = recipient
    else if (payload.feeRecipient === undefined) payload.feeRecipient = null
  }
  return { fees: payload, version: row.version, publishedBy: row.published_by, publishedAt: row.created_at }
}

async function getPublicAnnouncements(env: Env): Promise<unknown[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM announcements WHERE expires_at IS NULL OR expires_at = '' OR datetime(expires_at) > datetime('now') ORDER BY created_at DESC, id DESC LIMIT 20",
  ).all()
  return results ?? []
}

/** Latest published app release, or null until the first one is
 *  published. Served in /api/sync as `appUpdate` — the wallet shows it
 *  as an update prompt when it is newer than the running version. */
async function getLatestAppRelease(env: Env): Promise<{
  version: string
  notes: string | null
  url: string | null
  force: boolean
} | null> {
  const row = await env.DB.prepare('SELECT * FROM app_releases ORDER BY id DESC LIMIT 1').first<{
    version: string
    notes: string | null
    url: string | null
    force: number
  }>()
  if (!row) return null
  return { version: row.version, notes: row.notes, url: row.url, force: row.force === 1 }
}

async function getSignedConfig(env: Env): Promise<{
  version: string
  payload: unknown
  signature: string | null
  signatureValid: boolean
  publishedAt: string
} | null> {
  const row = await env.DB.prepare('SELECT * FROM config_versions ORDER BY id DESC LIMIT 1').first<{
    version: string
    payload_json: string
    signature: string | null
    created_at: string
  }>()
  if (!row) return null
  let signatureValid = false
  if (row.signature && env.CONFIG_SIGNING_SECRET) {
    const expected = b64url(await hmac(env.CONFIG_SIGNING_SECRET, row.payload_json))
    signatureValid = timingSafeEqual(new TextEncoder().encode(row.signature), new TextEncoder().encode(expected))
  }
  let payload: unknown = null
  try { payload = JSON.parse(row.payload_json) } catch { payload = null }
  return { version: row.version, payload, signature: row.signature, signatureValid, publishedAt: row.created_at }
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = (await req.json()) as unknown
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

// ---------------------------------------------------------------------------
// Push notifications (migration 0024, Expo Push API).
// The wallet registers its Expo push token with POST /api/push/register
// (public, no admin session); the admin broadcasts with POST
// /api/admin/notifications/send, which the Worker sends server-side to
// https://exp.host/--/api/v2/push/send — the browser never calls Expo
// directly, and the Expo Push API needs no auth key for sending to
// tokens, so no new secret is required.
// A push token is sensitive (it lets anyone push to that device): full
// tokens are NEVER logged and NEVER returned by any endpoint — the admin
// devices list shows only a truncation (first 8 + last 4 characters).
// ---------------------------------------------------------------------------
const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send'
const EXPO_PUSH_CHUNK_SIZE = 100
export const PUSH_TITLE_MAX = 100
export const PUSH_BODY_MAX = 500
const PUSH_TOKEN_RE = /^ExponentPushToken\[[A-Za-z0-9_-]{1,128}\]$/
const PUSH_TOKEN_MAX_LEN = 200

/** Truncated token for display/logs: first 8 + last 4 characters. A
 *  full token must never appear in a response or a log line. */
export function truncatePushToken(token: string): string {
  return token.length <= 12 ? '****' : `${token.slice(0, 8)}…${token.slice(-4)}`
}

/** Shortened wallet address for the admin devices list. */
function shortenWallet(address: string | null): string | null {
  if (!address) return null
  return address.length <= 12 ? address : `${address.slice(0, 6)}…${address.slice(-4)}`
}

type DeviceTokenRow = {
  id: number
  expo_push_token: string
  wallet_address: string | null
  platform: string
  app_version: string | null
  enabled: number
  created_at: string
  last_seen_at: string
}

// Rate limit for POST /api/push/register: 30 registrations per IP per
// 10 minutes. In-memory per isolate (a Worker isolate's memory is
// small and short-lived, and a register is a once-per-install call, so
// a D1 table would be heavier than the abuse it stops); a device that
// re-registers normally stays far under it. A burst above it gets 429.
const PUSH_REGISTER_LIMIT = 30
const PUSH_REGISTER_WINDOW_MS = 10 * 60 * 1000
const pushRegisterHits = new Map<string, { count: number; windowStart: number }>()
function pushRegisterAllowed(ip: string): boolean {
  const now = Date.now()
  const hit = pushRegisterHits.get(ip)
  if (!hit || now - hit.windowStart >= PUSH_REGISTER_WINDOW_MS) {
    pushRegisterHits.set(ip, { count: 1, windowStart: now })
    return true
  }
  if (hit.count >= PUSH_REGISTER_LIMIT) return false
  hit.count += 1
  return true
}

/** Send one chunk (<= 100 messages) to the Expo Push API and return the
 *  per-message tickets. A transport failure returns null — the caller
 *  counts the whole chunk as failed and moves on to the next chunk. */
async function sendExpoPushChunk(
  messages: { to: string; title: string; body: string }[],
): Promise<{ status: string; message?: string; details?: { error?: string } }[] | null> {
  let r: Response
  try {
    r = await fetchWithTimeout(
      EXPO_PUSH_URL,
      {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(messages),
      },
      15000,
    )
  } catch {
    return null
  }
  if (!r.ok) return null
  try {
    const parsed = (await r.json()) as { data?: unknown }
    return Array.isArray(parsed.data) ? (parsed.data as { status: string; message?: string; details?: { error?: string } }[]) : null
  } catch {
    return null
  }
}

/** Expo ticket errors that mean the token is dead and must never be
 *  retried: the device uninstalled the app (DeviceNotRegistered) or the
 *  token is not a valid Expo push token at all. */
function expoTicketIsDeadToken(ticket: { status: string; message?: string; details?: { error?: string } }): boolean {
  if (ticket.status !== 'error') return false
  if (ticket.details?.error === 'DeviceNotRegistered') return true
  return typeof ticket.message === 'string' && /not a valid expo push token/i.test(ticket.message)
}

// ---------------------------------------------------------------------------
// On-chain helpers (public JSON-RPC; no keys, no secrets)
// ---------------------------------------------------------------------------
async function fetchWithTimeout(url: string, init: RequestInit, ms = 8000): Promise<Response> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), ms)
  try {
    return await fetch(url, { ...init, signal: ctrl.signal })
  } finally {
    clearTimeout(t)
  }
}

// ---------------------------------------------------------------------------
// Circle User-Controlled Wallets proxy (Arc only, EOA first).
// One call, 8s timeout, no retries on 4xx (and no retries at all — a
// challenge must never be created twice by a retry). Circle's error
// code/message are surfaced honestly; the API key is never logged and
// never appears in any response.
// ---------------------------------------------------------------------------
type CircleResult =
  | { ok: true; status: number; data: unknown }
  | { ok: false; status: number; code: number | string; message: string }

/** Map a Circle HTTP status to the status this Worker returns: Circle
 *  4xx pass through (the caller's input or Circle account is wrong),
 *  Circle 5xx / unreachable become 502 (an upstream failure, not a
 *  client error). */
const circleStatusToHttp = (status: number): number => (status >= 400 && status < 500 ? status : 502)

async function circleCall(
  env: Env,
  path: string,
  init: { method: string; userToken?: string; body?: Record<string, unknown> },
): Promise<CircleResult> {
  // The Circle key comes from the admin-managed key named `circle`
  // (API Keys page, migration 0021) when one is stored, else the
  // CIRCLE_API_KEY Pages secret — the existing secret flow is untouched.
  const apiKey = await getEffectiveCircleApiKey(env)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: `Bearer ${apiKey ?? ''}`,
  }
  if (init.userToken) headers['x-user-token'] = init.userToken
  let r: Response
  try {
    r = await fetchWithTimeout(
      `${CIRCLE_API_BASE}${path}`,
      { method: init.method, headers, body: init.body ? JSON.stringify(init.body) : undefined },
      8000,
    )
  } catch {
    return { ok: false, status: 502, code: 'circle_unreachable', message: 'Circle API did not respond within 8 seconds. No challenge or user was created — try again.' }
  }
  let parsed: unknown = null
  try {
    parsed = await r.json()
  } catch {
    parsed = null
  }
  if (!r.ok) {
    const e = parseCircleError(parsed, r.status)
    return { ok: false, status: r.status, code: e.code, message: e.message }
  }
  return { ok: true, status: r.status, data: parsed }
}

/** Mint a short-lived (60-minute) user session for one Circle user:
 *  the userToken the SDK executes challenges with, plus the
 *  encryptionKey the SDK needs alongside it. Both are returned ONLY
 *  by POST /api/circle/session, to the device that registered the
 *  userId — never stored, never logged, never in any other response.
 *  circleUserToken below is the challenge-flow wrapper: challenges
 *  need only the token, so the key stays out of that path. */
async function circleUserSession(env: Env, externalUserId: string): Promise<{ ok: true; userToken: string; encryptionKey: string } | { ok: false; status: number; code: number | string; message: string }> {
  const res = await circleCall(env, '/v1/w3s/users/token', { method: 'POST', body: { userId: externalUserId } })
  if (!res.ok) return res
  const data = (res.data as { data?: { userToken?: unknown; encryptionKey?: unknown } } | null)?.data
  const userToken = typeof data?.userToken === 'string' ? data.userToken : ''
  const encryptionKey = typeof data?.encryptionKey === 'string' ? data.encryptionKey : ''
  if (userToken === '' || encryptionKey === '') {
    return { ok: false, status: 502, code: 'circle_bad_response', message: 'Circle returned no user token — the challenge was not created.' }
  }
  return { ok: true, userToken, encryptionKey }
}

/** Mint a short-lived (60-minute) user session token for one challenge
 *  call. The token is used once, in memory, and never stored or returned:
 *  the mobile SDK needs the challengeId only, plus its own session. */
async function circleUserToken(env: Env, externalUserId: string): Promise<{ ok: true; userToken: string } | { ok: false; status: number; code: number | string; message: string }> {
  const res = await circleUserSession(env, externalUserId)
  if (!res.ok) return res
  return { ok: true, userToken: res.userToken }
}

/** The public Circle App ID saved in D1 (circle_config, id = 1), or null
 *  when the admin has never saved one. Missing table (migration 0010
 *  not applied yet) reads as null, not a crash. */
async function getCircleAppId(env: Env): Promise<string | null> {
  try {
    const row = await env.DB.prepare('SELECT app_id FROM circle_config WHERE id = 1').first<{ app_id: string | null }>()
    const appId = row?.app_id ?? null
    return typeof appId === 'string' && appId !== '' ? appId : null
  } catch {
    return null
  }
}

// ---- Admin-managed API keys (migration 0021) ----
// A stored key is decrypted server-side only, with a key derived from
// CONFIG_SIGNING_SECRET. It is never logged and never returned in any
// response. A missing table, a missing secret, or an undecryptable
// value (e.g. the signing secret was rotated) all read as "no stored
// key" — callers fall back to the Pages secret.
/** Decrypted value of a stored named key, or null when there is none. */
async function getStoredApiKey(env: Env, name: string): Promise<string | null> {
  if (!env.CONFIG_SIGNING_SECRET) return null
  try {
    const row = await env.DB.prepare('SELECT value FROM api_keys WHERE name = ?').bind(name).first<{ value: string }>()
    if (!row?.value) return null
    const key = await deriveApiKeyEncryptionKey(env.CONFIG_SIGNING_SECRET)
    return await decryptApiKeyValue(key, row.value)
  } catch {
    return null
  }
}

/** The Circle API key the Worker actually uses: a stored key named
 *  `circle` (API Keys page) takes precedence over the CIRCLE_API_KEY
 *  Pages secret; without a stored key the secret flow is unchanged. */
async function getEffectiveCircleApiKey(env: Env): Promise<string | null> {
  return (await getStoredApiKey(env, API_KEY_CIRCLE_NAME)) ?? env.CIRCLE_API_KEY ?? null
}

/** Whether a named key exists in the api_keys store (presence only —
 *  the value is never read here). Used for the sign-in credentials
 *  presence map in GET /api/circle/config. */
async function hasStoredApiKey(env: Env, name: string): Promise<boolean> {
  try {
    const row = await env.DB.prepare('SELECT id FROM api_keys WHERE name = ?').bind(name).first<{ id: number }>()
    return Boolean(row)
  } catch {
    return false
  }
}

async function rpcCall(rpcUrl: string, method: string, params: unknown[]): Promise<unknown> {
  // Reads only (eth_getCode / eth_call), so retries are safe. The Arc
  // mainnet RPC answers in ~35–60 ms from the Workers runtime when
  // probed, yet the mainnet vault registration failed on the RPC check
  // twice on 2026-11-27 (~20:10 and ~20:23 WAT) — the check is flaky
  // even when the RPC is healthy, so it gets three attempts with
  // back-off instead of one.
  let lastError: unknown = null
  const delays = [500, 1500]
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, delays[attempt - 1]))
    try {
      const r = await fetchWithTimeout(rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }, 10000)
      if (!r.ok) throw new Error(`RPC ${method} failed: HTTP ${r.status}`)
      const body = (await r.json()) as { result?: unknown; error?: { message?: string } }
      if (body.error) throw new Error(`RPC ${method} error: ${body.error.message ?? 'unknown'}`)
      return body.result
    } catch (e) {
      lastError = e
    }
  }
  throw lastError
}

const pad32 = (addr: string) => '0'.repeat(24) + addr.slice(2).toLowerCase()
const hexToBigInt = (hex: string): bigint => {
  const h = hex.startsWith('0x') ? hex.slice(2) : hex
  return h === '' ? 0n : BigInt('0x' + h)
}
const slot = (hex: string, index: number): bigint => hexToBigInt(hex.slice(2 + index * 64, 2 + (index + 1) * 64))
const slotAddress = (hex: string, index: number): string =>
  '0x' + hex.slice(2 + index * 64 + 24, 2 + (index + 1) * 64)

async function ethCall(rpcUrl: string, to: string, data: string): Promise<string> {
  const result = await rpcCall(rpcUrl, 'eth_call', [{ to, data }, 'latest'])
  if (typeof result !== 'string') throw new Error('eth_call returned no data')
  return result
}

function decodeUintArray(hex: string): bigint[] {
  // ABI: [offset][length][items...]
  if (hex.length < 2 + 128) return []
  const len = Number(slot(hex, 1))
  const out: bigint[] = []
  for (let i = 0; i < len; i++) out.push(slot(hex, 2 + i))
  return out
}

function decodeAddressArray(hex: string): string[] {
  // ABI-encoded address[]: [offset=0x20][length][addr word ...], each
  // address in the low 20 bytes of its 32-byte word. Used to read a
  // Safe's getOwners() result.
  if (!hex || hex.length < 2 + 128) return []
  const len = Number(slot(hex, 1))
  const out: string[] = []
  for (let i = 0; i < len; i++) {
    out.push('0x' + hex.slice(2 + (2 + i) * 64 + 24, 2 + (3 + i) * 64))
  }
  return out
}

const LOCK_STATUSES = ['Active', 'PartiallySold', 'Completed', 'Matured', 'Broken'] as const

function decodeGetLock(hex: string): {
  owner: string
  token: string
  amountRemaining: string
  amountTotal: string
  entryPrice: string
  unlockTime: number
  stablecoin: string
  status: string
} | null {
  // StelixVault.Lock layout: owner, token, amountRemaining, amountTotal,
  // entryPrice, unlockTime, ladderStages offset, trailingStopBps, peakPrice,
  // breakMode, penaltyBps, autoSell, stablecoin, router, slippageBps,
  // minReceivePerStage, status, feeBps, penaltyRecipient, breakRequestedAt.
  if (!hex || hex.length < 2 + 19 * 64) return null
  const statusIdx = Number(slot(hex, 16))
  return {
    owner: slotAddress(hex, 0),
    token: slotAddress(hex, 1),
    amountRemaining: slot(hex, 2).toString(),
    amountTotal: slot(hex, 3).toString(),
    entryPrice: slot(hex, 4).toString(),
    unlockTime: Number(slot(hex, 5)),
    stablecoin: slotAddress(hex, 12),
    status: LOCK_STATUSES[statusIdx] ?? 'Unknown',
  }
}

async function dexScreenerPrice(tokenAddress: string): Promise<number | null> {
  try {
    const r = await fetchWithTimeout(`https://api.dexscreener.com/latest/dex/tokens/${tokenAddress}`, {}, 8000)
    if (!r.ok) return null
    const body = (await r.json()) as { pairs?: { priceUsd?: string }[] }
    const price = Number(body.pairs?.[0]?.priceUsd)
    return Number.isFinite(price) && price > 0 ? price : null
  } catch {
    return null
  }
}

type ChainRow = {
  id: string
  name: string
  chain_id: number
  rpc_urls: string
  explorer_url: string
  native_token: string
  native_decimals?: number | null
  stablecoin: string
  stablecoin_address: string
  stablecoin_decimals?: number | null
  gas_token?: string | null
  dex_router: string
  vault_address: string | null
  status: string
  is_default: number
  is_testnet?: number | null
  active?: number | null
  paired_chain_id?: string | null
  launchpad_address?: string | null
  token_factory_address?: string | null
  /** 1 = "coming soon": the wallet shows the chain disabled in the picker. */
  coming_soon?: number | null
}

async function getChains(env: Env): Promise<ChainRow[]> {
  const { results } = await env.DB.prepare('SELECT * FROM chains ORDER BY is_default DESC, name').all<ChainRow>()
  return results ?? []
}

async function explorerSourceVerified(env: Env, chain: ChainRow, address: string): Promise<{ checked: boolean; sourceVerified: boolean; note: string }> {
  // Etherscan-compatible API (ArcScan, BscScan, Etherscan, Basescan, Polygonscan).
  try {
    const base = chain.explorer_url.replace(/\/$/, '')
    const key = env.EXPLORER_API_KEY ? `&apikey=${encodeURIComponent(env.EXPLORER_API_KEY)}` : ''
    const r = await fetchWithTimeout(
      `${base}/api?module=contract&action=getsourcecode&address=${address}${key}`,
      {},
      8000,
    )
    if (!r.ok) return { checked: false, sourceVerified: false, note: `Explorer API returned HTTP ${r.status}; source verification not confirmed.` }
    const body = (await r.json()) as { status?: string; result?: { SourceCode?: string }[] }
    const src = body.result?.[0]?.SourceCode ?? ''
    return {
      checked: true,
      sourceVerified: src.length > 0,
      note: src.length > 0
        ? 'Source code is verified on the explorer.'
        : 'Contract code exists on-chain, but source is not verified on the explorer yet.',
    }
  } catch {
    return { checked: false, sourceVerified: false, note: 'Explorer API unreachable; source verification not confirmed.' }
  }
}

// Admin settings (migration 0016) — small key/value store for admin-only
// switches. The only setting today is 'mainnet_gate_bypass': '1' makes
// the mainnet gate optional (the admin's explicit choice, 2026-11-27),
// '0' or absent means the gate is enforced. It is read on every mainnet
// prepare / register, so flipping it takes effect immediately.
async function getSetting(env: Env, key: string): Promise<string | null> {
  try {
    const row = await env.DB.prepare('SELECT value FROM admin_settings WHERE key = ?').bind(key).first<{ value: string }>()
    return row?.value ?? null
  } catch {
    return null
  }
}

async function isGateBypassed(env: Env): Promise<boolean> {
  return (await getSetting(env, 'mainnet_gate_bypass')) === '1'
}

async function setSetting(env: Env, key: string, value: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO admin_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(key, value).run()
}

async function deleteSetting(env: Env, key: string): Promise<void> {
  await env.DB.prepare('DELETE FROM admin_settings WHERE key = ?').bind(key).run()
}

/** Admin-managed RPC nodes (rpc_nodes table, migration 0025). Served
 *  to the wallet in /api/sync as `rpcNodes` — ENABLED nodes only, in
 *  try order per chain. The wallet tries them in order when it fetches
 *  on-chain history and falls back to its built-in public RPCs when a
 *  chain has none. A missing table (migration not applied) serves an
 *  empty list instead of breaking the whole sync. */
async function getEnabledRpcNodes(env: Env): Promise<RpcNodeRow[]> {
  try {
    const { results } = await env.DB.prepare(
      'SELECT * FROM rpc_nodes WHERE enabled = 1 ORDER BY chain_id, sort_order, id',
    ).all()
    return (results ?? []).map(parseRpcNodeRow).filter((n): n is RpcNodeRow => n !== null)
  } catch {
    return []
  }
}

/** History + Discover source settings (admin_settings keys, see
 *  src/lib/historySettings.ts). Served to the wallet in /api/sync as
 *  smcDaoWallet / historyRpcEndpoint / historyCacheEnabled /
 *  historyMode — the field names are contractual, never rename them.
 *  Defaults apply when nothing is saved yet. Never serves push tokens
 *  or secrets. */
async function getHistorySettings(env: Env): Promise<HistorySettings> {
  return parseHistorySettings({
    smcDaoWallet: await getSetting(env, HISTORY_SETTING_KEYS.smcDaoWallet),
    historyRpcEndpoint: await getSetting(env, HISTORY_SETTING_KEYS.historyRpcEndpoint),
    historyCacheEnabled: await getSetting(env, HISTORY_SETTING_KEYS.historyCacheEnabled),
    historyMode: await getSetting(env, HISTORY_SETTING_KEYS.historyMode),
  })
}

/** Circle ARC token gate (admin_settings keys, see
 *  src/lib/circleTokens.ts). Served to the wallet in /api/sync as
 *  circleArcEnabled / circleArcAddress — the field names are
 *  contractual, never rename them. Defaults apply when nothing is
 *  saved yet (ARC off, no address). Never serves push tokens or
 *  secrets. */
async function getCircleArcSettings(env: Env): Promise<CircleArcSettings> {
  return parseCircleArcSettings({
    enabled: await getSetting(env, CIRCLE_ARC_SETTING_KEYS.enabled),
    address: await getSetting(env, CIRCLE_ARC_SETTING_KEYS.address),
  })
}

/** Circle USYC yield gate (Item 5 — one switch, default OFF). Stored
 *  in admin_settings (migration 0016, no new migration) and served to
 *  the wallet in /api/sync as circleUsycYieldEnabled — the field name
 *  is contractual, never rename it. Defaults apply when nothing is
 *  saved yet (section off). The switch only reveals the yield
 *  section; the section itself reports USYC as unavailable (no yield
 *  figures, no subscribe / redeem flow — see
 *  src/lib/circleTokens.ts for why neither can be built honestly for
 *  this wallet). Never serves push tokens or secrets. */
async function getCircleUsycYieldSettings(env: Env): Promise<CircleUsycYieldSettings> {
  return parseCircleUsycYieldSettings({
    enabled: await getSetting(env, CIRCLE_USYC_YIELD_SETTING_KEYS.enabled),
  })
}

/** Circle sign-in methods (Item 3 — social login / email OTP).
 *  Admin_settings keys, see src/lib/circle.ts. These flags are set by
 *  hand in the admin to mirror exactly what is enabled in Circle
 *  Console — no SDK or Circle API reports them, so they cannot be
 *  probed. Served to the wallet in GET /api/circle/config as
 *  `authMethods`. Defaults apply when nothing is saved yet (PIN
 *  only). Never serves push tokens or secrets. */
async function getCircleAuthMethods(env: Env): Promise<CircleAuthMethods> {
  return parseCircleAuthMethods({
    pin: await getSetting(env, CIRCLE_AUTH_METHOD_KEYS.pin),
    google: await getSetting(env, CIRCLE_AUTH_METHOD_KEYS.google),
    apple: await getSetting(env, CIRCLE_AUTH_METHOD_KEYS.apple),
    facebook: await getSetting(env, CIRCLE_AUTH_METHOD_KEYS.facebook),
    emailOtp: await getSetting(env, CIRCLE_AUTH_METHOD_KEYS.emailOtp),
  })
}

/** Circle product switches (Admin → Circle Products, Task 2). The
 *  four new switches live in admin_settings (see
 *  src/lib/circleProducts.ts); usycYield / arc / socialLogin reuse
 *  their existing flags (USYC yield gate, ARC gate, per-method auth
 *  flags) — this getter merges them, it never writes a second copy.
 *  Served to the wallet in /api/sync as the nested `circleProducts`
 *  object. Defaults apply when nothing is saved yet (new products
 *  ON; USYC yield / ARC OFF). Never serves push tokens or secrets. */
async function getCircleProducts(env: Env): Promise<CircleProducts> {
  const [usycYield, arc, auth] = await Promise.all([
    getCircleUsycYieldSettings(env),
    getCircleArcSettings(env),
    getCircleAuthMethods(env),
  ])
  return parseCircleProducts({
    gateway: await getSetting(env, CIRCLE_PRODUCT_SETTING_KEYS.gateway),
    bridge: await getSetting(env, CIRCLE_PRODUCT_SETTING_KEYS.bridge),
    eurc: await getSetting(env, CIRCLE_PRODUCT_SETTING_KEYS.eurc),
    cirbtc: await getSetting(env, CIRCLE_PRODUCT_SETTING_KEYS.cirbtc),
    usycYield: usycYield.enabled,
    arc: arc.enabled,
    socialLogin: auth.google || auth.apple || auth.facebook,
  })
}

/** Circle sign-in credentials (Task 3). Public identifiers from
 *  admin_settings (see src/lib/circleCredentials.ts); the two secrets
 *  are reported as presence only — their values are never read here,
 *  never returned, never put in /api/sync. Served to the wallet in
 *  GET /api/circle/config as `credentials` (the app reads them for
 *  display / diagnostics only — the native SDK takes no client IDs at
 *  runtime). */
async function getCircleCredentials(env: Env): Promise<CircleSignInCredentialsAdmin> {
  const [facebookClientTokenPresent, smtpPasswordPresent] = await Promise.all([
    hasStoredApiKey(env, CIRCLE_CRED_FACEBOOK_CLIENT_TOKEN_KEY),
    hasStoredApiKey(env, CIRCLE_CRED_SMTP_PASSWORD_KEY),
  ])
  return parseCircleSignInCredentialsAdmin({
    googleWebClientId: await getSetting(env, CIRCLE_CREDENTIAL_SETTING_KEYS.googleWebClientId),
    facebookAppId: await getSetting(env, CIRCLE_CREDENTIAL_SETTING_KEYS.facebookAppId),
    appleServicesId: await getSetting(env, CIRCLE_CREDENTIAL_SETTING_KEYS.appleServicesId),
    smtpHost: await getSetting(env, CIRCLE_CREDENTIAL_SETTING_KEYS.smtpHost),
    smtpPort: await getSetting(env, CIRCLE_CREDENTIAL_SETTING_KEYS.smtpPort),
    smtpUsername: await getSetting(env, CIRCLE_CREDENTIAL_SETTING_KEYS.smtpUsername),
    facebookClientTokenPresent,
    smtpPasswordPresent,
  })
}

async function mainnetGate(env: Env, chainId: string): Promise<{ pass: boolean; reasons: string[] }> {
  const reasons: string[] = []
  const latestRun = await env.DB.prepare(
    'SELECT * FROM audit_runs ORDER BY id DESC LIMIT 1',
  ).first<{ verdict: string; findings_json: string }>()
  let automatedPass = false
  if (latestRun) {
    try {
      const findings = JSON.parse(latestRun.findings_json) as AuditFinding[]
      const openCriticalHigh = findings.filter(
        (f) => (f.severity === 'critical' || f.severity === 'high') && f.status === 'open',
      ).length
      automatedPass = latestRun.verdict === 'pass' && openCriticalHigh === 0
    } catch {
      automatedPass = false
    }
  }
  const external = await env.DB.prepare(
    "SELECT * FROM external_audits WHERE verdict = 'pass' ORDER BY id DESC LIMIT 1",
  ).first<{ auditor: string }>()
  if (!automatedPass && !external) {
    reasons.push('No passing audit: run the automated audit with zero open critical/high findings, or record a passing independent audit.')
  }
  // The verified testnet deployment that gates a mainnet deploy lives
  // under the testnet counterpart row: a mainnet deploy of "arc-mainnet"
  // is gated by the verified testnet deployment on "arc", not by a
  // testnet deployment on "arc-mainnet" (which can never exist).
  const testnet = await env.DB.prepare(
    "SELECT * FROM deployments WHERE chain_id = ? AND env = 'testnet' AND verification_status = 'verified' ORDER BY id DESC LIMIT 1",
  ).bind(testnetChainIdFor(chainId)).first<{ id: number }>()
  if (!testnet) reasons.push('No verified testnet deployment on this chain yet.')
  const smoke = await env.DB.prepare(
    "SELECT * FROM gate_attestations WHERE chain_id = ? AND kind = 'smoke' ORDER BY id DESC LIMIT 1",
  ).bind(chainId).first<{ id: number }>()
  if (!smoke) reasons.push('No small-value mainnet smoke-test attestation recorded for this chain.')
  return { pass: reasons.length === 0, reasons }
}

async function handleLogin(req: Request, env: Env): Promise<Response> {
  const ip = clientIp(req)
  const body = await readJson(req)
  const email = String(body.email ?? '').trim().toLowerCase()
  const password = String(body.password ?? '')

  // Global brake first: it counts failures from EVERY IP, so a rotating
  // attacker cannot dodge it by changing address. A paused login records
  // no new failure, so the pause always heals as the window slides.
  const brake = await getLoginBrakeState(env)
  if (brake.state === 'paused') {
    try {
      const recent = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM security_events WHERE category = ? AND datetime(created_at) > datetime('now', '-10 minutes')",
      ).bind('login-brake').first<{ n: number }>()
      if ((recent?.n ?? 0) === 0) {
        await logSecurityEvent(env, req, 'login-brake', 'intercepted', `sign-in paused: ${brake.failures} failed sign-ins in 10 minutes`)
      }
    } catch { /* the pause stands even if the feed write fails */ }
    return json({ error: 'Too many failed sign-ins across the system — sign-in is paused for a few minutes. Try again shortly.', brake: true }, 429)
  }
  if (brake.state === 'slowing') {
    await sleep(2000)
  }

  const row = await env.DB.prepare('SELECT attempts, locked_until FROM login_attempts WHERE ip = ?').bind(ip).first<{ attempts: number; locked_until: string | null }>()
  if (row?.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
    return json({ error: 'Too many failed attempts. Try again in 15 minutes.' }, 429)
  }

  const emailOk = email.length > 0 && email === (env.ADMIN_EMAIL ?? '').toLowerCase()
  const passOk = emailOk && password.length > 0 && (await verifyPassword(password, await getPasswordHash(env)))
  if (!emailOk || !passOk) {
    const attempts = (row?.attempts ?? 0) + 1
    const lockedUntil = attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null
    await env.DB.prepare(
      'INSERT INTO login_attempts (ip, attempts, last_attempt_at, locked_until) VALUES (?, ?, datetime(\'now\'), ?) ON CONFLICT(ip) DO UPDATE SET attempts = excluded.attempts, last_attempt_at = excluded.last_attempt_at, locked_until = excluded.locked_until',
    ).bind(ip, attempts, lockedUntil).run()
    await audit(env, email || ip, 'admin.login_failed', `failed sign-in from ${ip} (${attempts} attempts)`)
    // Cyber feed: every failed sign-in is an event; the 5th failure also
    // fires the gunner — the IP is blocked at the Worker for 60 minutes,
    // on top of the 15-minute login lockout above.
    await logSecurityEvent(env, req, 'login-failed', 'failed', `failed admin sign-in (${attempts} attempts)`)
    if (attempts >= 5) {
      try {
        await blockIp(env, ip, '5 failed admin sign-ins', 'auto-block', 60)
        await logSecurityEvent(env, req, 'brute-force', 'intercepted', `IP blocked for 60 minutes after 5 failed admin sign-ins`)
      } catch {
        // The lockout above already stops the login; the block is a bonus.
      }
    }
    return json({ error: attempts >= 5 ? 'Too many failed attempts. Try again in 15 minutes.' : 'Invalid email or password.' }, 401)
  }

  await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run()
  await audit(env, email, 'admin.login', `admin sign-in from ${ip}`)
  // A sign-in that went through is also a feed event — a login from a
  // new IP or country is the first sign of a successful penetration.
  await logSecurityEvent(env, req, 'login', 'success', `admin sign-in from ${ip}`)
  const token = await makeSession(email, env.ADMIN_SESSION_SECRET, await getSessionVersion(env))
  return json({ ok: true, email }, 200, { 'set-cookie': sessionCookie(token) })
}

// Change the admin password from inside the admin. The caller must already
// be signed in AND know the current password. The new hash is stored in D1
// (admin_auth) and the session version is bumped, so every existing session
// — including this browser's — stops working and must sign in again.
async function handleChangePassword(req: Request, env: Env, authed: string): Promise<Response> {
  const body = await readJson(req)
  const current = String(body.currentPassword ?? '')
  const next = String(body.newPassword ?? '')
  if (!current || !next) return json({ error: 'Current and new password are both required.' }, 400)
  if (next.length < 12) return json({ error: 'New password must be at least 12 characters.' }, 400)
  if (next === current) return json({ error: 'New password must be different from the current one.' }, 400)
  if (!(await verifyPassword(current, await getPasswordHash(env)))) {
    return json({ error: 'Current password is wrong.' }, 401)
  }
  const hash = await hashPassword(next)
  const version = await getSessionVersion(env)
  await env.DB.prepare(
    `INSERT INTO admin_auth (id, password_hash, session_version, updated_at) VALUES (1, ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET password_hash = excluded.password_hash, session_version = excluded.session_version, updated_at = excluded.updated_at`,
  ).bind(hash, version + 1).run()
  await audit(env, authed, 'admin.password_changed', 'admin password changed from the admin; all sessions invalidated')
  return json({ ok: true })
}

/**
 * CORS for the web wallet (2026-11-30): the browser build at
 * https://stelix-v2-web.pages.dev (and its preview deploys) calls the
 * public API routes cross-origin — /api/sync, /api/circle/config,
 * /api/circle/users, /api/circle/session, /api/circle/challenges,
 * /api/circle/wallets. Without Access-Control-Allow-Origin the browser
 * blocks every one of those fetches, so Circle can never start on web
 * even with a working SDK. Only the wallet's own Pages origins are
 * allowed (exact host + preview subdomains); anything else gets no
 * CORS headers, exactly as before. The app sends no cookies on these
 * calls, so no credentials mode is needed — the origin is reflected
 * (never `*`), which keeps the admin's cookie session out of
 * cross-origin reach. Preflight OPTIONS is answered 204 with the
 * same headers. Admin routes (/api/admin/*) are never CORS-enabled.
 */
const WEB_WALLET_ORIGINS = [/^https:\/\/stelix-v2-web\.pages\.dev$/, /^https:\/\/[a-z0-9-]+\.stelix-v2-web\.pages\.dev$/]

function isCorsApiPath(path: string): boolean {
  return path.startsWith('/api/') && !path.startsWith('/api/admin/')
}

function corsOrigin(req: Request): string | null {
  const origin = req.headers.get('origin')
  if (!origin) return null
  if (!isCorsApiPath(new URL(req.url).pathname)) return null
  return WEB_WALLET_ORIGINS.some((re) => re.test(origin)) ? origin : null
}

function withCors(req: Request, res: Response): Response {
  const origin = corsOrigin(req)
  if (!origin) return res
  const headers = new Headers(res.headers)
  headers.set('access-control-allow-origin', origin)
  headers.set('vary', 'Origin')
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

function corsPreflight(req: Request): Response {
  const origin = corsOrigin(req)
  if (!origin) return new Response(null, { status: 204 })
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '86400',
      vary: 'Origin',
    },
  })
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method === 'OPTIONS') return corsPreflight(req)
    return withCors(req, await handleFetch(req, env))
  },
}

async function handleFetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    const path = url.pathname

    if (path === '/api/health') return json({ ok: true, env: env.ENVIRONMENT })

    // Cyber Defense: a blocked IP is refused on EVERY route — admin,
    // public API and wallet sync alike — before any handler runs. The
    // hit is recorded so the admin sees the attacker still knocking.
    if (await isIpBlocked(env, clientIp(req))) {
      await logSecurityEvent(env, req, 'blocked-ip', 'blocked', 'request refused: IP is on the blocklist')
      return json({ error: 'forbidden' }, 403)
    }

    if (path === '/api/admin/login' && req.method === 'POST') return handleLogin(req, env)
    if (path === '/api/admin/logout' && req.method === 'POST') {
      return json({ ok: true }, 200, { 'set-cookie': sessionCookie(null) })
    }
    if (path === '/api/admin/session' && req.method === 'GET') {
      const email = await readSession(req, env)
      if (!email) return json({ authenticated: false }, 401)
      return json({ authenticated: true, email })
    }

    // Public feeds for the mobile app (no admin session).
    if (path === '/api/config' && req.method === 'GET') {
      const config = await getSignedConfig(env)
      if (!config) return json({ config: null, note: 'No signed config published yet.' })
      return json({ config })
    }
    if (path === '/api/announcements' && req.method === 'GET') {
      return json({ announcements: await getPublicAnnouncements(env) })
    }

    // Public fee feed for the mobile app (no admin session). The wallet
    // shows the admin's fee when one is published and an honest "no admin
    // fee published yet" state otherwise — never a hardcoded fee that
    // silently overrides an admin edit.
    if (path === '/api/fees' && req.method === 'GET') {
      const latest = await getLatestFees(env)
      if (!latest.fees) return json({ fees: null, note: 'No fee config published yet. Defaults apply in the app until you save one.' })
      return json({ fees: latest.fees, version: latest.version, publishedBy: latest.publishedBy, publishedAt: latest.publishedAt })
    }

    // Public token registry for the mobile app (no admin session). The
    // wallet uses it to badge imported tokens as "verified in the Stelix
    // registry"; a token removed here loses the badge on the next sync.
    // Importing an unregistered token by address is still allowed — the
    // wallet says so instead of blocking it.
    if (path === '/api/tokens' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM tokens ORDER BY chain_id, sort_order, symbol').all()
      return json({ tokens: results ?? [] })
    }

    // Public logo serve (no admin session). Logos are uploaded from the
    // Launchpad page and stored in D1 (R2 is not enabled on this account);
    // the upload returns a short https URL of this shape, which is what
    // gets stored on-chain as the token's logoURI — the image bytes
    // themselves can never live on-chain (100 KB would cost ~62M gas).
    // Keys are random and never overwritten, so the response is immutable.
    const logoMatch = /^\/api\/logo\/([A-Za-z0-9_-]{1,64})$/.exec(path)
    if (logoMatch && req.method === 'GET') {
      const row = await env.DB.prepare('SELECT content_type, data FROM launch_logos WHERE key = ?').bind(logoMatch[1]).first<{ content_type: string; data: string }>()
      if (!row) return json({ error: 'logo not found' }, 404)
      const bin = atob(row.data)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      return new Response(bytes, {
        headers: {
          'content-type': row.content_type,
          'cache-control': 'public, max-age=31536000, immutable',
        },
      })
    }

    // Public maintenance state for the mobile app (no admin session).
    if (path === '/api/maintenance' && req.method === 'GET') {
      return json({ maintenance: await getMaintenanceState(env) })
    }

    // Single polling endpoint for the mobile app (no admin session):
    // chains + tombstones + fees + announcements + signed config +
    // token registry + maintenance, plus the monotonic sync version.
    // The wallet polls this every ~45s and re-applies state only when
    // `version` changes. This is live polling, not push.
    // `networkMode` is the admin's global testnet/mainnet switch (null =
    // never set: the wallet shows all networks, as before).
    if (path === '/api/sync' && req.method === 'GET') {
      const version = await getSyncVersion(env)
      const chains = await getChains(env)
      const deletedIds = await getDeletedChainIds(env)
      const latestFees = await getLatestFees(env)
      const announcements = await getPublicAnnouncements(env)
      const config = await getSignedConfig(env)
      const { results: tokenRows } = await env.DB.prepare('SELECT * FROM tokens ORDER BY chain_id, sort_order, symbol').all<Record<string, unknown>>()
      // Hidden is always served as 0/1, even on rows written before
      // migration 0023 added the column (those read as missing = 0).
      // The wallet hides hidden tokens from My Assets; the admin list
      // keeps showing them so they can be unhidden.
      const tokens = (tokenRows ?? []).map((t) => ({ ...t, hidden: t.hidden === 1 ? 1 : 0 }))
      const maintenance = await getMaintenanceState(env)
      const networkMode = await getNetworkMode(env)
      const appUpdate = await getLatestAppRelease(env)
      const historySettings = await getHistorySettings(env)
      const circleArc = await getCircleArcSettings(env)
      const circleUsycYield = await getCircleUsycYieldSettings(env)
      const circleProducts = await getCircleProducts(env)
      const rpcNodes = await getEnabledRpcNodes(env)
      return json({
        version,
        chains,
        deletedIds,
        fees: latestFees.fees,
        feeVersion: latestFees.version,
        feePublishedAt: latestFees.publishedAt,
        announcements,
        config,
        tokens: tokens ?? [],
        maintenance,
        networkMode,
        appUpdate,
        smcDaoWallet: historySettings.smcDaoWallet,
        historyRpcEndpoint: historySettings.historyRpcEndpoint,
        historyCacheEnabled: historySettings.historyCacheEnabled,
        historyMode: historySettings.historyMode,
        rpcNodes,
        circleArcEnabled: circleArc.enabled,
        circleArcAddress: circleArc.address,
        circleUsycYieldEnabled: circleUsycYield.enabled,
        // Circle product switches (Admin → Circle Products): the
        // nested object the wallet parses (see
        // apps/mobile/src/lib/circleProducts.ts). The flat
        // circleArcEnabled / circleUsycYieldEnabled fields above
        // stay as the reused gates' own shape.
        circleProducts,
      })
    }

    // Public launchpad feed for the mobile app (no admin session).
    // Only APPROVED launches are listed. Empty until a launch is recorded
    // in D1 — never invented launches. Contract addresses come from the Arc
    // chain row (migration 0004) and are null until a verified deploy.
    if (path === '/api/launches' && req.method === 'GET') {
      const { results } = await env.DB.prepare(
        "SELECT * FROM launches WHERE approval_status = 'approved' ORDER BY created_at DESC, id DESC LIMIT 100",
      ).all()
      const arc = await env.DB.prepare('SELECT * FROM chains WHERE id = ?').bind('arc').first<ChainRow & { launchpad_address?: string | null; token_factory_address?: string | null }>()
      const managerRow = await env.DB.prepare(
        'SELECT liquidity_manager FROM launches WHERE liquidity_manager IS NOT NULL ORDER BY id DESC LIMIT 1',
      ).first<{ liquidity_manager: string | null }>()
      return json({
        launches: results ?? [],
        launchpadAddress: arc?.launchpad_address ?? null,
        factoryAddress: arc?.token_factory_address ?? null,
        liquidityManager: managerRow?.liquidity_manager ?? null,
        note: (arc?.launchpad_address ?? null)
          ? 'Live launches on Arc testnet. Liquidity lock is pending Arc DEX confirmation until a liquidity manager is set.'
          : 'No launches yet — launches go live once the launchpad contracts are deployed on Arc testnet',
      })
    }

    // Public chain registry for the mobile app (no admin session).
    // The wallet reads this to list chains (apps/mobile/src/lib/adminChains.ts)
    // so a chain added here appears in the picker/Discover/Swap with no app
    // rebuild. Every chain WRITE stays behind the admin session below.
    // A chain listed here is NOT usable for locks/swaps until its vault and
    // DEX router are verified on the explorer and registered — the wallet
    // must say that honestly.
    if (path === '/api/chains' && req.method === 'GET') {
      const chains = await getChains(env)
      // deletedIds are the tombstones: a slug here must never reappear in
      // the wallet, even from its built-in fallback registry.
      return json({ chains, deletedIds: await getDeletedChainIds(env), version: await getSyncVersion(env) })
    }

    // ---- Push device registration (public — the wallet calls these, no
    // admin session). A token is upserted by its value: re-registering
    // refreshes wallet/platform/app_version/last_seen_at. Full tokens
    // are never returned here (only the truncated form, for debugging).
    if (path === '/api/push/register' && req.method === 'POST') {
      if (!pushRegisterAllowed(clientIp(req))) {
        return json({ error: 'Too many registrations from this address — try again in a few minutes.' }, 429)
      }
      const body = await readJson(req)
      const token = String(body.expoPushToken ?? '').trim()
      const platform = String(body.platform ?? '').trim().toLowerCase()
      const walletAddress = body.walletAddress ? String(body.walletAddress).trim().toLowerCase() : null
      const appVersion = body.appVersion ? String(body.appVersion).trim() : null
      const enabled = body.enabled !== false && body.enabled !== 0
      if (!PUSH_TOKEN_RE.test(token) || token.length > PUSH_TOKEN_MAX_LEN) {
        return json({ error: 'expoPushToken must look like ExponentPushToken[...]' }, 400)
      }
      if (platform !== 'ios' && platform !== 'android') {
        return json({ error: "platform must be 'ios' or 'android'" }, 400)
      }
      if (walletAddress !== null && !isAddress(walletAddress)) {
        return json({ error: 'walletAddress must be a 0x address' }, 400)
      }
      if (appVersion !== null && appVersion.length > 50) {
        return json({ error: 'appVersion must be 50 characters or fewer' }, 400)
      }
      const now = new Date().toISOString()
      const existing = await env.DB.prepare('SELECT * FROM device_tokens WHERE expo_push_token = ?').bind(token).first<DeviceTokenRow>()
      if (existing) {
        await env.DB.prepare(
          'UPDATE device_tokens SET wallet_address = ?, platform = ?, app_version = ?, enabled = ?, last_seen_at = ? WHERE id = ?',
        ).bind(walletAddress, platform, appVersion, enabled ? 1 : 0, now, existing.id).run()
        return json({ ok: true, registered: true, updated: true, token: truncatePushToken(token) })
      }
      const run = await env.DB.prepare(
        'INSERT INTO device_tokens (expo_push_token, wallet_address, platform, app_version, enabled, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(token, walletAddress, platform, appVersion, enabled ? 1 : 0, now, now).run()
      const id = (run as unknown as { meta?: { last_row_id?: number } }).meta?.last_row_id ?? null
      return json({ ok: true, registered: true, updated: false, id, token: truncatePushToken(token) }, 201)
    }
    if (path === '/api/push/unregister' && req.method === 'POST') {
      const body = await readJson(req)
      const token = String(body.expoPushToken ?? '').trim()
      const walletAddress = body.walletAddress ? String(body.walletAddress).trim().toLowerCase() : null
      if (!PUSH_TOKEN_RE.test(token) || token.length > PUSH_TOKEN_MAX_LEN) {
        return json({ error: 'expoPushToken must look like ExponentPushToken[...]' }, 400)
      }
      if (walletAddress !== null && !isAddress(walletAddress)) {
        return json({ error: 'walletAddress must be a 0x address' }, 400)
      }
      const existing = await env.DB.prepare('SELECT * FROM device_tokens WHERE expo_push_token = ?').bind(token).first<DeviceTokenRow>()
      if (!existing) return json({ ok: true, disabled: false })
      if (walletAddress !== null && existing.wallet_address && existing.wallet_address.toLowerCase() !== walletAddress) {
        return json({ error: 'walletAddress does not match the wallet that registered this token' }, 403)
      }
      await env.DB.prepare('UPDATE device_tokens SET enabled = ? WHERE id = ?').bind(0, existing.id).run()
      return json({ ok: true, disabled: true })
    }

    // ---- Circle User-Controlled Wallets (Arc only, SCA for new wallets) ----
    // Proxy for api.circle.com /v1/w3s/. These routes are PUBLIC to
    // the mobile wallet (no admin session) — the wallet has no admin
    // cookie and never will. The auth model is the device userId:
    // the app generates a random UUID once per device, registers it
    // with POST /api/circle/users, and every later call is keyed by
    // that same userId -> circle_users mapping. A caller can only
    // mint a session or create a challenge for a userId that exists
    // in the mapping, the userId itself is unguessable, and executing
    // any challenge still needs the user's PIN in the Circle SDK on
    // their own device — creating a challenge alone moves no funds.
    // The backend creates challenges; the mobile SDK executes them
    // and the user approves with their PIN. The backend never holds
    // a user key share and never signs for a user. Admin-only Circle
    // settings (POST /api/admin/circle-config) stay behind the admin
    // session gate below.
    if (path === '/api/circle/users' && req.method === 'POST') {
      const body = await readJson(req)
      const userId = String(body.userId ?? '').trim()
      const email = body.email ? String(body.email).trim() : null
      if (userId.length < 5 || userId.length > 50) {
        return json({ error: 'userId is required (5–50 characters) — pass the Stelix user id; Circle stores it as the external user id.' }, 400)
      }
      if (email !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json({ error: 'email must be a valid email address' }, 400)
      }
      const existing = await env.DB.prepare('SELECT * FROM circle_users WHERE user_id = ?').bind(userId).first<{ circle_user_id: string; email: string | null }>()
      if (existing) {
        return json({ ok: true, userId, circleUserId: existing.circle_user_id, email: existing.email, existing: true })
      }
      if (!(await getEffectiveCircleApiKey(env))) {
        return json({ error: 'CIRCLE_API_KEY is not set — save a key named `circle` on the API Keys page, or set it with: wrangler pages secret put CIRCLE_API_KEY --project-name stelix-admin. No Circle user was created.', code: 'circle_api_key_missing' }, 503)
      }
      const res = await circleCall(env, '/v1/w3s/users', { method: 'POST', body: { userId } })
      if (!res.ok) return json({ error: res.message, code: res.code, circleStatus: res.status }, circleStatusToHttp(res.status))
      const circleUserId = (res.data as { data?: { id?: unknown } } | null)?.data?.id
      if (typeof circleUserId !== 'string' || circleUserId === '') {
        return json({ error: 'Circle returned no user id — the user was not recorded.', code: 'circle_bad_response' }, 502)
      }
      await env.DB.prepare('INSERT INTO circle_users (user_id, circle_user_id, email, created_by) VALUES (?, ?, ?, ?)').bind(userId, circleUserId, email, 'circle-mobile').run()
      await audit(env, null, 'circle.user_create', `Circle user created for ${userId} (Circle id ${circleUserId})`)
      return json({ ok: true, userId, circleUserId, email }, 201)
    }
    // Mint a fresh 60-minute session for the mapped Circle user.
    // The userToken + encryptionKey go ONLY to the device that
    // registered this userId: they are never stored, never logged,
    // and appear in no other response. The mobile SDK needs them to
    // execute challenges; the backend's own challenge flow mints a
    // separate token and never returns it.
    if (path === '/api/circle/session' && req.method === 'POST') {
      const body = await readJson(req)
      const userId = String(body.userId ?? '').trim()
      if (userId.length < 5 || userId.length > 50) {
        return json({ error: 'userId is required (5–50 characters) — pass the Stelix user id; Circle stores it as the external user id.' }, 400)
      }
      const mapping = await env.DB.prepare('SELECT * FROM circle_users WHERE user_id = ?').bind(userId).first<{ circle_user_id: string }>()
      if (!mapping) {
        return json({ error: `No Circle user is registered for userId "${userId}" — create one first with POST /api/circle/users.`, code: 'circle_user_not_found' }, 404)
      }
      if (!(await getEffectiveCircleApiKey(env))) {
        return json({ error: 'CIRCLE_API_KEY is not set — save a key named `circle` on the API Keys page, or set it with: wrangler pages secret put CIRCLE_API_KEY --project-name stelix-admin. No session was created.', code: 'circle_api_key_missing' }, 503)
      }
      const session = await circleUserSession(env, userId)
      if (!session.ok) return json({ error: session.message, code: session.code, circleStatus: session.status }, circleStatusToHttp(session.status))
      return json({ userId, userToken: session.userToken, encryptionKey: session.encryptionKey })
    }
    // Device tokens for social / email sign-in (Item 3). The mobile
    // SDK needs a { deviceToken, deviceEncryptionKey } pair before it
    // can run performLogin (social) or verifyOTP (email code) — and
    // minting one needs the API key, so it lives here, never in the
    // app. The pair is returned once to the device that asked for it;
    // it is never stored or logged. The email call also triggers
    // Circle sending the OTP email (via the SMTP provider configured
    // in Console — Circle does not send the email itself).
    // Public to the mobile wallet, like the other /api/circle/*
    // routes: the deviceId comes from the SDK on the device, and a
    // device token alone creates no user, wallet or challenge — the
    // user still has to complete the provider / OTP sign-in on their
    // own device to get a session.
    if ((path === '/api/circle/device-token/social' || path === '/api/circle/device-token/email') && req.method === 'POST') {
      const isEmail = path.endsWith('/email')
      const body = await readJson(req)
      const { value, errors } = validateCircleDeviceTokenInput(body, { email: isEmail })
      if (!value) return json({ error: errors[0] ?? 'invalid request', details: errors }, 400)
      if (!(await getEffectiveCircleApiKey(env))) {
        return json({ error: 'CIRCLE_API_KEY is not set — save a key named `circle` on the API Keys page, or set it with: wrangler pages secret put CIRCLE_API_KEY --project-name stelix-admin. No device token was created.', code: 'circle_api_key_missing' }, 503)
      }
      const circlePath = isEmail ? '/v1/w3s/users/email/token' : '/v1/w3s/users/social/token'
      const res = await circleCall(env, circlePath, {
        method: 'POST',
        body: {
          idempotencyKey: value.idempotencyKey,
          deviceId: value.deviceId,
          ...(value.email ? { email: value.email } : {}),
        },
      })
      if (!res.ok) return json({ error: res.message, code: res.code, circleStatus: res.status }, circleStatusToHttp(res.status))
      const deviceToken = parseCircleDeviceToken(res.data)
      if (!deviceToken) {
        return json({ error: 'Circle returned no device token — sign-in was not started.', code: 'circle_bad_response' }, 502)
      }
      return json({ data: deviceToken })
    }
    // Refresh a social / email login session before its 14-day
    // userToken expires. The app sends the userToken + refreshToken
    // from its in-memory login result; the Worker forwards them to
    // Circle (POST /v1/w3s/users/token/refresh) and returns the new
    // session. Nothing is stored or logged — the refreshToken is a
    // secret that only ever travels over HTTPS between the device and
    // this Worker. PIN sessions do not use this endpoint: they are
    // re-minted via POST /api/circle/session (60-minute tokens).
    if (path === '/api/circle/session/refresh' && req.method === 'POST') {
      const body = await readJson(req)
      const { value, errors } = validateCircleRefreshInput(body)
      if (!value) return json({ error: errors[0] ?? 'invalid request', details: errors }, 400)
      if (!(await getEffectiveCircleApiKey(env))) {
        return json({ error: 'CIRCLE_API_KEY is not set — save a key named `circle` on the API Keys page, or set it with: wrangler pages secret put CIRCLE_API_KEY --project-name stelix-admin. The session was not refreshed.', code: 'circle_api_key_missing' }, 503)
      }
      const res = await circleCall(env, '/v1/w3s/users/token/refresh', {
        method: 'POST',
        body: {
          userToken: value.userToken,
          refreshToken: value.refreshToken,
          ...(value.deviceId ? { deviceId: value.deviceId } : {}),
        },
      })
      if (!res.ok) return json({ error: res.message, code: res.code, circleStatus: res.status }, circleStatusToHttp(res.status))
      const refreshed = parseCircleRefreshedSession(res.data)
      if (!refreshed) {
        return json({ error: 'Circle returned no refreshed session — sign in again.', code: 'circle_bad_response' }, 502)
      }
      return json(refreshed)
    }
    if (path === '/api/circle/challenges' && req.method === 'POST') {
      const body = await readJson(req)
      const { value, errors } = validateCircleChallengeInput(body)
      if (!value) {
        return json({ error: errors[0] ?? 'invalid challenge', details: errors }, 400)
      }
      // executeContract is allowlisted, not open: a registered
      // StelixVault, an Arc-USDC approve to a registered vault or a
      // GatewayWallet, or a deposit on a GatewayWallet (see
      // isAllowedCircleExecuteContract). The old vault-only check
      // refused every approve step — including the lock flow's own
      // approve, since the token contract is never a vault.
      if (value.type === 'executeContract') {
        const chains = await getChains(env)
        const vaultAddresses = chains.map((c) => c.vault_address).filter((a): a is string => Boolean(a))
        if (!isAllowedCircleExecuteContract(value, vaultAddresses)) {
          return json({ error: `Contract ${value.contractAddress} is not an allowed Circle contract call — executeContract only targets a registered StelixVault, an Arc USDC approve to a registered vault or the Gateway deposit contract, or a deposit on the Gateway deposit contract.`, code: 'contract_not_allowed' }, 400)
        }
      }
      // Token path (social / email login): the login session's
      // userToken IS the user's identity to Circle, so there is no
      // userId mapping to look up — Circle never gave us an external
      // userId for these users, and POST /api/circle/users is bypassed
      // for them. The token is used as the X-User-Token for this one
      // challenge call and never stored. PIN path: the mapping lookup
      // below, exactly as before.
      const mapping = value.userToken
        ? null
        : await env.DB.prepare('SELECT * FROM circle_users WHERE user_id = ?').bind(value.userId).first<{ circle_user_id: string }>()
      if (!value.userToken && !mapping) {
        return json({ error: `No Circle user is registered for userId "${value.userId}" — create one first with POST /api/circle/users.`, code: 'circle_user_not_found' }, 404)
      }
      if (!(await getEffectiveCircleApiKey(env))) {
        return json({ error: 'CIRCLE_API_KEY is not set — save a key named `circle` on the API Keys page, or set it with: wrangler pages secret put CIRCLE_API_KEY --project-name stelix-admin. No challenge was created.', code: 'circle_api_key_missing' }, 503)
      }
      let challengeUserToken: string
      if (value.userToken) {
        challengeUserToken = value.userToken
      } else {
        const tokenRes = await circleUserToken(env, value.userId)
        if (!tokenRes.ok) return json({ error: tokenRes.message, code: tokenRes.code, circleStatus: tokenRes.status }, circleStatusToHttp(tokenRes.status))
        challengeUserToken = tokenRes.userToken
      }
      const { path: circlePath, body: circleBody } = buildCircleChallengeRequest(value, crypto.randomUUID())
      const res = await circleCall(env, circlePath, { method: 'POST', userToken: challengeUserToken, body: circleBody })
      if (!res.ok) return json({ error: res.message, code: res.code, circleStatus: res.status }, circleStatusToHttp(res.status))
      const challengeId = (res.data as { data?: { challengeId?: unknown } } | null)?.data?.challengeId
      if (typeof challengeId !== 'string' || challengeId === '') {
        return json({ error: 'Circle returned no challengeId — the challenge was not created.', code: 'circle_bad_response' }, 502)
      }
      // Audit trail only: the user token is never stored, and only the
      // challengeId is returned to the caller. Token-path challenges
      // have no Circle user id on file — the audit records the app's
      // derived login key (e.g. `social:Google:<uuid>`) instead, so
      // the row stays queryable.
      try {
        await env.DB.prepare('INSERT INTO circle_challenges (challenge_id, circle_user_id, type, blockchain, wallet_id, contract_address) VALUES (?, ?, ?, ?, ?, ?)').bind(challengeId, mapping?.circle_user_id ?? (value.userId || 'login-session'), value.type, value.blockchain, value.walletId ?? null, value.contractAddress ?? null).run()
      } catch {
        // The challenge already exists at Circle; a D1 audit write must
        // not fail the response.
      }
      await audit(env, null, 'circle.challenge_create', `${value.type} challenge ${challengeId} created for ${value.userId || 'login session'} on ${value.blockchain}`)
      return json({ challengeId, type: value.type, blockchain: value.blockchain }, 201)
    }
    if (path === '/api/circle/wallets' && req.method === 'GET') {
      // Token path (social / email login): the login session's
      // userToken identifies the user to Circle directly — GET
      // /v1/w3s/wallets with the token in the X-User-Token header
      // lists that user's wallets with no userId at all. The token
      // travels in a header, never in the query string (query strings
      // get logged); it is never stored. PIN path below is unchanged.
      const sessionToken = (req.headers.get('x-circle-user-token') ?? '').trim()
      if (sessionToken !== '') {
        if (!(await getEffectiveCircleApiKey(env))) {
          return json({ error: 'CIRCLE_API_KEY is not set — save a key named `circle` on the API Keys page, or set it with: wrangler pages secret put CIRCLE_API_KEY --project-name stelix-admin.', code: 'circle_api_key_missing' }, 503)
        }
        const res = await circleCall(env, '/v1/w3s/wallets', { method: 'GET', userToken: sessionToken })
        if (!res.ok) return json({ error: res.message, code: res.code, circleStatus: res.status }, circleStatusToHttp(res.status))
        const wallets = (res.data as { data?: { wallets?: unknown } } | null)?.data?.wallets
        return json({ wallets: Array.isArray(wallets) ? wallets : [] })
      }
      const userId = (url.searchParams.get('userId') ?? '').trim()
      if (!userId) return json({ error: 'userId query parameter is required' }, 400)
      const mapping = await env.DB.prepare('SELECT * FROM circle_users WHERE user_id = ?').bind(userId).first<{ circle_user_id: string }>()
      if (!mapping) {
        return json({ error: `No Circle user is registered for userId "${userId}" — create one first with POST /api/circle/users.`, code: 'circle_user_not_found' }, 404)
      }
      if (!(await getEffectiveCircleApiKey(env))) {
        return json({ error: 'CIRCLE_API_KEY is not set — save a key named `circle` on the API Keys page, or set it with: wrangler pages secret put CIRCLE_API_KEY --project-name stelix-admin.', code: 'circle_api_key_missing' }, 503)
      }
      const res = await circleCall(env, `/v1/w3s/wallets?userId=${encodeURIComponent(mapping.circle_user_id)}`, { method: 'GET' })
      if (!res.ok) return json({ error: res.message, code: res.code, circleStatus: res.status }, circleStatusToHttp(res.status))
      const wallets = (res.data as { data?: { wallets?: unknown } } | null)?.data?.wallets
      return json({ wallets: Array.isArray(wallets) ? wallets : [], userId })
    }
    const circleTxMatch = /^\/api\/circle\/transactions\/([A-Za-z0-9-]+)$/.exec(path)
    if (circleTxMatch && req.method === 'GET') {
      if (!(await getEffectiveCircleApiKey(env))) {
        return json({ error: 'CIRCLE_API_KEY is not set — save a key named `circle` on the API Keys page, or set it with: wrangler pages secret put CIRCLE_API_KEY --project-name stelix-admin.', code: 'circle_api_key_missing' }, 503)
      }
      const res = await circleCall(env, `/v1/w3s/transactions/${encodeURIComponent(circleTxMatch[1])}`, { method: 'GET' })
      if (!res.ok) return json({ error: res.message, code: res.code, circleStatus: res.status }, circleStatusToHttp(res.status))
      const transaction = (res.data as { data?: unknown } | null)?.data ?? null
      return json({ transaction })
    }
    if (path === '/api/circle/config' && req.method === 'GET') {
      // Stored `circle` key (API Keys page) wins; otherwise the Pages secret.
      const storedCircleKey = await getStoredApiKey(env, API_KEY_CIRCLE_NAME)
      const apiKeyConfigured = Boolean(storedCircleKey ?? env.CIRCLE_API_KEY)
      const apiKeySource: 'stored' | 'secret' | null = storedCircleKey ? 'stored' : env.CIRCLE_API_KEY ? 'secret' : null
      const appId = await getCircleAppId(env)
      const appIdConfigured = appId !== null
      let circleReachable: boolean | null = null
      let circleAppIdMatches: boolean | null = null
      let circleError: string | null = null
      if (apiKeyConfigured) {
        // Harmless read: GET /v1/w3s/config/entity returns the App ID
        // Circle associates with this API key. It tests the key without
        // creating anything, and lets the admin see whether the saved App
        // ID matches the one Circle reports.
        const res = await circleCall(env, '/v1/w3s/config/entity', { method: 'GET' })
        if (res.ok) {
          circleReachable = true
          const liveAppId = (res.data as { data?: { appId?: unknown } } | null)?.data?.appId
          if (typeof liveAppId === 'string' && liveAppId !== '') {
            circleAppIdMatches = appIdConfigured ? liveAppId === appId : null
          }
        } else {
          circleReachable = false
          circleError = res.message
        }
      }
      const chains = await getChains(env)
      const vaultDeployed = chains.some((c) => Boolean(c.vault_address))
      const note = !apiKeyConfigured
        ? 'CIRCLE_API_KEY is not set — save a key named `circle` on the API Keys page, or set it with: wrangler pages secret put CIRCLE_API_KEY --project-name stelix-admin.'
        : !appIdConfigured
          ? 'API key is set. Save your Circle App ID below (Circle Console → Web3 Services) so the mobile SDK can initialise.'
          : !vaultDeployed
            ? 'Circle is configured, but no StelixVault is deployed yet — lock (executeContract) challenges are refused until a vault is deployed and registered in Chain Manager.'
            : 'Circle is configured and a vault is registered.'
      // Never the key, never the full App ID — only a masked prefix.
      return json({
        configured: apiKeyConfigured && appIdConfigured,
        appIdConfigured,
        apiKeyConfigured,
        apiKeySource,
        arcTestnet: true,
        appIdMasked: maskAppId(appId),
        circleReachable,
        circleAppIdMatches,
        circleError,
        vaultDeployed,
        // Sign-in methods the admin switched on to mirror Circle
        // Console (PIN only until the admin enables more). The wallet
        // renders only these — never a probed or guessed list.
        authMethods: await getCircleAuthMethods(env),
        // Sign-in credentials the admin saved (Admin → Circle →
        // Sign-in credentials). Public identifiers + a presence map
        // for the secrets — never a secret value. The app reads them
        // for display / diagnostics only: the native SDK takes no
        // client IDs at runtime.
        credentials: await getCircleCredentials(env),
        note,
      })
    }

    // Everything below requires a valid admin session.
    const authed = await readSession(req, env)
    if (!authed && path.startsWith('/api/')) {
      // Cyber feed: someone probing an admin endpoint without a session.
      // The session check itself (/api/admin/session) is excluded — the
      // login page calls it on every load, and a 401 there is normal.
      if (path.startsWith('/api/admin/') && path !== '/api/admin/session' && path !== '/api/admin/logout') {
        await logSecurityEvent(env, req, 'unauthorized-admin', 'intercepted', `unauthenticated request to ${path}`)
      }
      return json({ error: 'admin session required — sign in first' }, 401)
    }
    if (!authed) {
      // Non-API paths fall through to the SPA below only when authed; otherwise
      // the SPA itself redirects to login via its session check.
    }

    // Change the admin password from inside the admin (see handleChangePassword).
    if (path === '/api/admin/change-password' && req.method === 'POST') {
      if (!authed) return json({ error: 'admin session required — sign in first' }, 401)
      return handleChangePassword(req, env, authed)
    }

    if (path === '/api/admin/circle-config' && req.method === 'POST') {
      const body = await readJson(req)
      const appId = String(body.appId ?? '').trim()
      if (!isValidCircleAppId(appId)) {
        return json({ error: 'appId must be the Circle App ID — a UUID from your Circle Console (Web3 Services). It was not saved.' }, 400)
      }
      const existing = await env.DB.prepare('SELECT id FROM circle_config WHERE id = 1').first<{ id: number }>()
      if (existing) {
        await env.DB.prepare("UPDATE circle_config SET app_id = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?").bind(appId, authed, 1).run()
      } else {
        await env.DB.prepare('INSERT INTO circle_config (id, app_id, updated_by) VALUES (?, ?, ?)').bind(1, appId, authed).run()
      }
      await audit(env, authed, 'circle.config_set', `Circle App ID saved (${maskAppId(appId)}) — the App ID is public, not a secret; the API key stays a Wrangler secret`)
      return json({ ok: true, appIdMasked: maskAppId(appId) })
    }

    // ---- Dashboard (live: D1 + on-chain vault balances) ----
    if (path === '/api/admin/dashboard' && req.method === 'GET') {
      const chains = await getChains(env)
      const locksCount = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM locks WHERE status IN ('Active', 'PartiallySold')",
      ).first<{ n: number }>()
      const autoSells = await env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(amount_usd), 0) AS volume FROM auto_sells').first<{ n: number; volume: number }>()
      const lastRun = await env.DB.prepare('SELECT * FROM keeper_runs ORDER BY started_at DESC LIMIT 1').first<{
        started_at: string
        status: string
        failed: number
      }>()
      const failedRuns = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM keeper_runs WHERE status = 'failed' AND datetime(started_at) > datetime('now', '-24 hours')",
      ).first<{ n: number }>()
      const configRow = await env.DB.prepare('SELECT version FROM config_versions ORDER BY id DESC LIMIT 1').first<{ version: string }>()

      const tvlByChain: { chain: string; chainId: string; vault: string | null; tvlUsd: number | null; note: string }[] = []
      let totalTvl = 0
      for (const chain of chains) {
        if (!chain.vault_address) {
          tvlByChain.push({ chain: chain.name, chainId: chain.id, vault: null, tvlUsd: 0, note: 'No vault deployed on this chain yet.' })
          continue
        }
        const rpcUrl = (chain.rpc_urls.split(',')[0] ?? '').trim()
        const { results: tokenRows } = await env.DB.prepare('SELECT * FROM tokens WHERE chain_id = ?').bind(chain.id).all<{
          symbol: string
          address: string
          decimals: number
        }>()
        const tokens = [...(tokenRows ?? [])]
        if (chain.stablecoin_address && !tokens.some((t) => t.address.toLowerCase() === chain.stablecoin_address.toLowerCase())) {
          tokens.push({ symbol: chain.stablecoin, address: chain.stablecoin_address, decimals: 6 })
        }
        let tvl = 0
        let failed = false
        for (const token of tokens) {
          try {
            const raw = await ethCall(rpcUrl, token.address, '0x70a08231' + pad32(chain.vault_address))
            const balance = Number(hexToBigInt(raw)) / 10 ** token.decimals
            if (balance <= 0) continue
            const price = token.symbol === chain.stablecoin ? 1 : await dexScreenerPrice(token.address)
            if (price === null) { failed = true; continue }
            tvl += balance * price
          } catch {
            failed = true
          }
        }
        if (failed && tvl === 0) {
          tvlByChain.push({ chain: chain.name, chainId: chain.id, vault: chain.vault_address, tvlUsd: null, note: 'Vault balance or price unavailable — RPC or price feed unreachable. TVL is not shown rather than guessed.' })
        } else {
          tvlByChain.push({ chain: chain.name, chainId: chain.id, vault: chain.vault_address, tvlUsd: Math.round(tvl * 100) / 100, note: failed ? 'Partial: some token prices were unavailable and are excluded.' : 'Live on-chain vault balances.' })
          totalTvl += tvl
        }
      }
      const lastRunAt = lastRun?.started_at ?? null
      const minutesSinceLastRun = lastRunAt ? Math.max(0, Math.round((Date.now() - new Date(lastRunAt).getTime()) / 60000)) : null
      const keeperHealth =
        minutesSinceLastRun === null
          ? 'No runs yet'
          : minutesSinceLastRun <= 10
            ? 'Healthy'
            : minutesSinceLastRun <= 60
              ? 'Stale'
              : 'Down'
      return json({
        tvlByChain,
        totalTvlUsd: Math.round(totalTvl * 100) / 100,
        activeLocks: locksCount?.n ?? 0,
        autoSells: autoSells?.n ?? 0,
        autoSellVolumeUsd: Math.round((autoSells?.volume ?? 0) * 100) / 100,
        keeperHealth,
        keeperLastRunAt: lastRunAt,
        keeperMinutesSinceLastRun: minutesSinceLastRun,
        keeperFailedRuns24h: failedRuns?.n ?? 0,
        configVersion: configRow?.version ?? 'not published',
      })
    }

    // ---- Chains ----
    // GET /api/chains is public (above, before the auth gate) — the wallet
    // reads the registry from it. Everything here writes and needs a session.
    if (path === '/api/admin/chains' && req.method === 'POST') {
      const body = await readJson(req)
      const { value, errors } = validateChainInput(body)
      if (!value || !value.id || !value.name || value.chainId === undefined) {
        const first = Object.values(errors)[0] ?? 'invalid chain'
        return json({ error: first, details: errors }, 400)
      }
      const chain = value as ChainInput
      const bySlug = await env.DB.prepare('SELECT id FROM chains WHERE id = ?').bind(chain.id).first()
      if (bySlug) return json({ error: 'A chain with that slug already exists', details: { id: 'A chain with that slug already exists' } }, 409)
      const byChainId = await env.DB.prepare('SELECT id FROM chains WHERE chain_id = ?').bind(chain.chainId).first<{ id: string }>()
      if (byChainId) return json({ error: `Chain id ${chain.chainId} is already used by "${byChainId.id}"`, details: { chainId: `Chain id ${chain.chainId} is already used by "${byChainId.id}"` } }, 409)
      const isDefault = chain.isDefault ? 1 : 0
      if (isDefault) await env.DB.prepare('UPDATE chains SET is_default = 0').run()
      await env.DB.prepare(
        'INSERT INTO chains (id, name, chain_id, rpc_urls, explorer_url, native_token, native_decimals, stablecoin, stablecoin_address, stablecoin_decimals, gas_token, dex_router, vault_address, status, is_testnet, active, paired_chain_id, is_default, coming_soon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(
        chain.id, chain.name, chain.chainId, chain.rpcUrls.join(','), chain.explorerUrl,
        chain.nativeToken, chain.nativeDecimals, chain.stablecoin, chain.stablecoinAddress,
        chain.stablecoinDecimals, chain.gasToken, chain.dexRouter, chain.vaultAddress,
        chain.status, chain.isTestnet ? 1 : 0, chain.active ? 1 : 0, chain.pairedChainId, isDefault,
        chain.comingSoon ? 1 : 0,
      ).run()
      // Re-adding a slug that was previously deleted clears its tombstone.
      await env.DB.prepare('DELETE FROM deleted_chains WHERE id = ?').bind(chain.id).run()
      await bumpSync(env)
      await audit(env, authed, 'chain.create', `chain ${chain.id} (${chain.name}, chainId ${chain.chainId}) created`)
      return json({ ok: true, id: chain.id }, 201)
    }
    const chainToggle = /^\/api\/admin\/chains\/([a-z0-9-]+)\/active$/.exec(path)
    if (chainToggle && req.method === 'PATCH') {
      const id = chainToggle[1]
      const body = await readJson(req)
      if (typeof body.active !== 'boolean') return json({ error: 'active must be true or false' }, 400)
      const chain = await env.DB.prepare('SELECT * FROM chains WHERE id = ?').bind(id).first<ChainRow>()
      if (!chain) return json({ error: 'chain not found' }, 404)
      await env.DB.prepare("UPDATE chains SET active = ?, updated_at = datetime('now') WHERE id = ?").bind(body.active ? 1 : 0, id).run()
      await bumpSync(env)
      await audit(env, authed, body.active ? 'chain.enable' : 'chain.disable', `chain ${id} ${body.active ? 'enabled' : 'disabled'} (active=${body.active})`)
      return json({ ok: true, id, active: body.active })
    }
    // Coming-soon toggle: same pattern as /active, but it only flips the
    // badge — the chain stays listed in the wallet, shown disabled. A
    // coming-soon chain can never be selected, so it can never be used
    // for a balance, swap or lock. (No validateChainInput here, so Pi —
    // chain_id 0, non-EVM — can be toggled too.)
    const chainComingSoon = /^\/api\/admin\/chains\/([a-z0-9-]+)\/coming-soon$/.exec(path)
    if (chainComingSoon && req.method === 'PATCH') {
      const id = chainComingSoon[1]
      const body = await readJson(req)
      if (typeof body.comingSoon !== 'boolean') return json({ error: 'comingSoon must be true or false' }, 400)
      const chain = await env.DB.prepare('SELECT * FROM chains WHERE id = ?').bind(id).first<ChainRow>()
      if (!chain) return json({ error: 'chain not found' }, 404)
      await env.DB.prepare("UPDATE chains SET coming_soon = ?, updated_at = datetime('now') WHERE id = ?").bind(body.comingSoon ? 1 : 0, id).run()
      await bumpSync(env)
      await audit(env, authed, body.comingSoon ? 'chain.coming_soon' : 'chain.coming_soon_off', `chain ${id} marked ${body.comingSoon ? 'coming soon' : 'live'} (coming_soon=${body.comingSoon})`)
      return json({ ok: true, id, comingSoon: body.comingSoon })
    }
    const chainUpdate = /^\/api\/admin\/chains\/([a-z0-9-]+)$/.exec(path)
    if (chainUpdate && (req.method === 'POST' || req.method === 'PUT')) {
      const id = chainUpdate[1]
      const body = await readJson(req)
      const { value, errors } = validateChainInput(body, { partial: true })
      if (!value) {
        const first = Object.values(errors)[0] ?? 'invalid chain update'
        return json({ error: first, details: errors }, 400)
      }
      if (value.pairedChainId !== undefined && value.pairedChainId !== null && value.pairedChainId === id) {
        return json({ error: 'a chain cannot be paired with itself', details: { pairedChainId: 'a chain cannot be paired with itself' } }, 400)
      }
      const chain = await env.DB.prepare('SELECT * FROM chains WHERE id = ?').bind(id).first<ChainRow>()
      if (!chain) return json({ error: 'chain not found' }, 404)
      if (value.chainId !== undefined && value.chainId !== chain.chain_id) {
        const clash = await env.DB.prepare('SELECT id FROM chains WHERE chain_id = ?').bind(value.chainId).first<{ id: string }>()
        if (clash) return json({ error: `Chain id ${value.chainId} is already used by "${clash.id}"`, details: { chainId: `Chain id ${value.chainId} is already used by "${clash.id}"` } }, 409)
      }
      const updates: string[] = []
      const values: unknown[] = []
      const set = (col: string, val: unknown) => { updates.push(`${col} = ?`); values.push(val) }
      if (value.name !== undefined) set('name', value.name)
      if (value.chainId !== undefined) set('chain_id', value.chainId)
      if (value.rpcUrls !== undefined) set('rpc_urls', value.rpcUrls.join(','))
      if (value.explorerUrl !== undefined) set('explorer_url', value.explorerUrl)
      if (value.nativeToken !== undefined) set('native_token', value.nativeToken)
      if (value.nativeDecimals !== undefined) set('native_decimals', value.nativeDecimals)
      if (value.stablecoin !== undefined) set('stablecoin', value.stablecoin)
      if (value.stablecoinAddress !== undefined) set('stablecoin_address', value.stablecoinAddress)
      if (value.stablecoinDecimals !== undefined) set('stablecoin_decimals', value.stablecoinDecimals)
      if (value.gasToken !== undefined) set('gas_token', value.gasToken === '' ? chain.native_token : value.gasToken)
      if (value.dexRouter !== undefined) set('dex_router', value.dexRouter)
      if (value.vaultAddress !== undefined) set('vault_address', value.vaultAddress)
      if (value.launchpadAddress !== undefined) set('launchpad_address', value.launchpadAddress)
      if (value.tokenFactoryAddress !== undefined) set('token_factory_address', value.tokenFactoryAddress)
      if (value.status !== undefined) {
        set('status', value.status)
        // A status change implies the testnet flag unless it was set explicitly.
        if (value.isTestnet === undefined) set('is_testnet', value.status === 'testnet' ? 1 : 0)
      }
      if (value.isTestnet !== undefined) set('is_testnet', value.isTestnet ? 1 : 0)
      if (value.active !== undefined) set('active', value.active ? 1 : 0)
      if (value.pairedChainId !== undefined) set('paired_chain_id', value.pairedChainId)
      if (value.isDefault === true) {
        await env.DB.prepare('UPDATE chains SET is_default = 0').run()
        set('is_default', 1)
      }
      if (updates.length === 0) return json({ error: 'nothing to update' }, 400)
      set('updated_at', new Date().toISOString())
      await env.DB.prepare(`UPDATE chains SET ${updates.join(', ')} WHERE id = ?`).bind(...values, id).run()
      await bumpSync(env)
      await audit(env, authed, 'chain.update', `chain ${id} updated: ${updates.join(', ')}`)
      return json({ ok: true })
    }

    // ---- Delete a chain ----
    // Refuses (409) when the chain is the wallet default, has a vault
    // deployed, has a recorded deployment, or still has registered
    // tokens — deleting any of those would orphan live state. A clean
    // chain is deleted and tombstoned in `deleted_chains`, so the wallet
    // removes it on its next sync and can never resurrect it from its
    // built-in fallback. Re-adding the same slug later clears the
    // tombstone (see the create handler above).
    const chainDelete = /^\/api\/admin\/chains\/([a-z0-9-]+)$/.exec(path)
    if (chainDelete && req.method === 'DELETE') {
      const id = chainDelete[1]
      const chain = await env.DB.prepare('SELECT * FROM chains WHERE id = ?').bind(id).first<ChainRow>()
      if (!chain) return json({ error: 'chain not found' }, 404)
      if (chain.is_default === 1) {
        return json({ error: `Cannot delete "${chain.name}": it is the default chain. Make another chain the default first.`, code: 'chain_is_default' }, 409)
      }
      if (chain.vault_address) {
        return json({ error: `Cannot delete "${chain.name}": a vault is deployed at ${chain.vault_address}. A chain with a deployed vault can never be deleted from the registry.`, code: 'chain_has_vault' }, 409)
      }
      const deployment = await env.DB.prepare('SELECT id FROM deployments WHERE chain_id = ? LIMIT 1').bind(id).first<{ id: number }>()
      if (deployment) {
        return json({ error: `Cannot delete "${chain.name}": a deployment is recorded for it. Deployments are permanent audit history.`, code: 'chain_has_deployment' }, 409)
      }
      const tokenCount = await env.DB.prepare('SELECT COUNT(*) AS n FROM tokens WHERE chain_id = ?').bind(id).first<{ n: number }>()
      if ((tokenCount?.n ?? 0) > 0) {
        return json({ error: `Cannot delete "${chain.name}": ${tokenCount?.n} token(s) are still registered on it. Remove them from the Token Registry first.`, code: 'chain_has_tokens' }, 409)
      }
      await env.DB.prepare('DELETE FROM chains WHERE id = ?').bind(id).run()
      await env.DB.prepare('INSERT INTO deleted_chains (id) VALUES (?)').bind(id).run()
      await bumpSync(env)
      await audit(env, authed, 'chain.delete', `chain ${id} (${chain.name}) deleted and tombstoned`)
      return json({ ok: true, id, deleted: true })
    }

    // ---- Tokens / DEX registry ----
    if (path === '/api/admin/tokens' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM tokens ORDER BY chain_id, sort_order, symbol').all()
      return json({ tokens: results ?? [] })
    }
    if (path === '/api/admin/tokens' && req.method === 'POST') {
      const body = await readJson(req)
      const symbol = String(body.symbol ?? '').trim().toUpperCase()
      const chainId = String(body.chainId ?? body.chain_id ?? '').trim()
      const address = String(body.address ?? '').trim()
      const decimals = Number(body.decimals ?? 18)
      if (!symbol || !chainId || !address) return json({ error: 'symbol, chainId and address are required' }, 400)
      if (!isAddress(address)) return json({ error: 'address must be a valid 0x address (Solana tokens are registered by the Solana program, not here)' }, 400)
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) return json({ error: 'decimals must be 0-36' }, 400)
      const chain = await env.DB.prepare('SELECT id FROM chains WHERE id = ?').bind(chainId).first()
      if (!chain) return json({ error: 'chain not found in Chain Manager' }, 400)
      const existing = await env.DB.prepare('SELECT id FROM tokens WHERE chain_id = ? AND address = ?').bind(chainId, address).first()
      if (existing) return json({ error: 'Token already registered for this chain' }, 409)
      // New tokens go last in their chain's My Assets order; the admin
      // moves them with POST /api/admin/tokens/order.
      const maxRow = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM tokens WHERE chain_id = ?').bind(chainId).first<{ m: number }>()
      const sortOrder = Number.isFinite(maxRow?.m) ? (maxRow?.m ?? -1) + 1 : 0
      const run = await env.DB.prepare(
        'INSERT INTO tokens (symbol, chain_id, address, decimals, verified, featured, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(symbol, chainId, address, decimals, body.verified ? 1 : 0, body.featured ? 1 : 0, sortOrder).run()
      await bumpSync(env)
      await audit(env, authed, 'token.add', `${symbol} on ${chainId} (${address})`)
      const id = (run as unknown as { meta?: { last_row_id?: number } }).meta?.last_row_id ?? null
      return json({ ok: true, id }, 201)
    }
    if (path === '/api/admin/tokens/order' && req.method === 'POST') {
      // Reorder a chain's registry tokens: the body carries the full id
      // order for that chain; position in the list is the new sort_order.
      // The wallet syncs tokens in this order into My Assets.
      const body = await readJson(req)
      const chainId = String(body.chainId ?? body.chain_id ?? '').trim()
      const ids = Array.isArray(body.ids) ? body.ids.map((v: unknown) => Number(v)).filter((n: number) => Number.isInteger(n)) : []
      if (!chainId || ids.length === 0) return json({ error: 'chainId and a non-empty ids list are required' }, 400)
      for (let i = 0; i < ids.length; i++) {
        await env.DB.prepare('UPDATE tokens SET sort_order = ? WHERE id = ?').bind(i, ids[i]).run()
      }
      await bumpSync(env)
      await audit(env, authed, 'token.reorder', `reordered ${ids.length} registry tokens on ${chainId}`)
      return json({ ok: true })
    }
    if (path === '/api/admin/tokens' && req.method === 'DELETE') {
      const id = url.searchParams.get('id')
      if (!id) return json({ error: 'id required' }, 400)
      await env.DB.prepare('DELETE FROM tokens WHERE id = ?').bind(Number(id)).run()
      await bumpSync(env)
      await audit(env, authed, 'token.remove', `token id ${id} removed`)
      return json({ ok: true })
    }
    // ---- BEGIN: Token registry edit (Tokens page Edit button) ----
    // PATCH /api/admin/tokens/:id — updates only the registry DISPLAY of
    // a token: display name, display symbol, verified, featured, sort
    // order, logo and hidden. A second worker's block (launch terms) sits later
    // in this file — this block is separate, in the tokens section.
    //
    // GUARDRAIL (server-side, the UI only mirrors it): on-chain truth
    // is NEVER editable — address, chain_id and decimals are rejected
    // outright if sent. A name/symbol edit only changes what the app
    // shows; the on-chain token is untouched. Sort order is plain
    // digits (BigInt-checked, scientific notation rejected, same rule
    // as launchTerms.ts). The logo must be empty (clear it) or a valid
    // https URL — uploaded logos come back from
    // POST /api/admin/launches/logo as an https /api/logo/<key> URL.
    // Hidden is a display flag only (0/1, or a boolean from the admin
    // checkbox): a hidden token stays in the registry and in /api/sync
    // with hidden = 1, so the wallet hides it from My Assets while the
    // admin can still see and unhide it. It is never a delete.
    // The display name lives in tokens.name (migration 0022) and the
    // hidden flag in tokens.hidden (migration 0023): if an edit for
    // either arrives before its migration is applied, it is refused
    // with a clear error instead of failing on a missing column.
    const tokenIdMatch = /^\/api\/admin\/tokens\/(\d+)$/.exec(path)
    if (tokenIdMatch && req.method === 'PATCH') {
      const id = Number(tokenIdMatch[1])
      const body = await readJson(req)
      if (body.address !== undefined || body.chainId !== undefined || body.chain_id !== undefined || body.decimals !== undefined) {
        return json({ error: 'address, chain and decimals are on-chain truth and cannot be edited — only the registry display (name, symbol, verified, featured, sort order, logo, hidden) can change' }, 400)
      }
      const row = await env.DB.prepare('SELECT * FROM tokens WHERE id = ?').bind(id).first()
      if (!row) return json({ error: 'token not found' }, 404)
      const sets: string[] = []
      const values: unknown[] = []
      const set = (col: string, v: unknown) => { sets.push(`${col} = ?`); values.push(v) }
      const pick = (camel: string, snake: string): unknown => body[camel] ?? body[snake]
      const name = pick('displayName', 'name')
      const symbol = pick('displaySymbol', 'symbol')
      const verified = pick('verified', 'verified')
      const featured = pick('featured', 'featured')
      const sortOrder = pick('sortOrder', 'sort_order')
      const logoUrl = pick('logoUrl', 'logo_url')
      const hidden = pick('hidden', 'hidden')
      if (name !== undefined) {
        const displayName = normalizeDisplayName(String(name))
        if (displayName === null) return json({ error: 'displayName must be at most 64 characters' }, 400)
        const cols = await env.DB.prepare('PRAGMA table_info(tokens)').all<{ name: string }>()
        const hasNameCol = (cols.results ?? []).some((c) => c.name === 'name')
        if (!hasNameCol) return json({ error: 'display name edits need migration 0022_token_display_name applied first — the tokens.name column does not exist yet' }, 400)
        set('name', displayName === '' ? null : displayName)
      }
      if (symbol !== undefined) {
        const displaySymbol = normalizeDisplaySymbol(String(symbol))
        if (displaySymbol === null) return json({ error: 'displaySymbol must be 1–32 characters' }, 400)
        set('symbol', displaySymbol)
      }
      if (verified !== undefined) {
        if (typeof verified !== 'boolean') return json({ error: 'verified must be true or false' }, 400)
        set('verified', verified ? 1 : 0)
      }
      if (featured !== undefined) {
        if (typeof featured !== 'boolean') return json({ error: 'featured must be true or false' }, 400)
        set('featured', featured ? 1 : 0)
      }
      if (sortOrder !== undefined) {
        const order = parseSortOrder(String(sortOrder))
        if (order === null) return json({ error: 'sortOrder must be a plain non-negative integer — scientific notation such as "1e+3" is not accepted' }, 400)
        set('sort_order', order)
      }
      if (logoUrl !== undefined) {
        const logo = String(logoUrl).trim()
        if (!isValidLogoUrl(logo)) return json({ error: 'logoUrl must be empty (clear the logo) or a valid https URL, e.g. the URL returned by the logo upload' }, 400)
        set('logo_url', logo === '' ? null : logo)
      }
      if (hidden !== undefined) {
        const flag = parseHidden(hidden)
        if (flag === null) return json({ error: 'hidden must be 0 or 1' }, 400)
        const cols = await env.DB.prepare('PRAGMA table_info(tokens)').all<{ name: string }>()
        const hasHiddenCol = (cols.results ?? []).some((c) => c.name === 'hidden')
        if (!hasHiddenCol) return json({ error: 'hidden edits need migration 0023_token_hidden applied first — the tokens.hidden column does not exist yet' }, 400)
        set('hidden', flag)
      }
      if (sets.length === 0) return json({ error: 'nothing to update' }, 400)
      await env.DB.prepare(`UPDATE tokens SET ${sets.join(', ')} WHERE id = ?`).bind(...values, id).run()
      await bumpSync(env)
      await audit(env, authed, 'token.update', `token id ${id} updated: ${sets.join(', ')}`)
      return json({ ok: true })
    }
    // ---- END: Token registry edit ----
    if (path === '/api/admin/tokens/search' && req.method === 'GET') {
      const q = (url.searchParams.get('q') ?? '').trim()
      const chainFilter = (url.searchParams.get('chain') ?? '').trim()
      if (q.length < 2) return json({ error: 'q must be at least 2 characters' }, 400)
      try {
        const r = await fetchWithTimeout(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(q)}`, {}, 8000)
        if (!r.ok) return json({ error: `DexScreener search failed: HTTP ${r.status}` }, 502)
        const body = (await r.json()) as { pairs?: { chainId: string; dexId: string; baseToken: { address: string; symbol: string; name: string }; priceUsd?: string; url?: string }[] }
        const seen = new Set<string>()
        const tokens = (body.pairs ?? [])
          .filter((p) => !chainFilter || p.chainId === chainFilter)
          .filter((p) => {
            const key = `${p.chainId}:${p.baseToken.address.toLowerCase()}`
            if (seen.has(key)) return false
            seen.add(key)
            return true
          })
          .slice(0, 20)
          .map((p) => ({
            symbol: p.baseToken.symbol,
            name: p.baseToken.name,
            chain: p.chainId,
            address: p.baseToken.address,
            priceUsd: p.priceUsd ? Number(p.priceUsd) : null,
            dex: p.dexId,
            pairUrl: p.url ?? null,
            source: 'DexScreener',
          }))
        return json({ tokens, source: 'DexScreener (live)' })
      } catch {
        return json({ error: 'DexScreener search unreachable' }, 502)
      }
    }

    // ---- Cyber Defense (migration 0018) ----
    // The live feed the Cyber page polls: newest first. The blocklist
    // check, login hooks and unauthorized-admin hook above write here.
    if (path === '/api/admin/security-events' && req.method === 'GET') {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 200), 1), 500)
      const { results } = await env.DB.prepare('SELECT * FROM security_events ORDER BY id DESC LIMIT ?').bind(limit).all()
      return json({ events: results ?? [] })
    }
    if (path === '/api/admin/security-blocks' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM security_blocks WHERE active = ? ORDER BY id DESC').bind(1).all()
      return json({ blocks: results ?? [] })
    }
    // The gunner: block an IP at the Worker. minutes null = permanent
    // until an admin unblocks it. The block takes effect on the very
    // next request from that IP, on every route.
    if (path === '/api/admin/security-blocks' && req.method === 'POST') {
      const body = await readJson(req)
      const ip = String(body.ip ?? '').trim()
      const reason = String(body.reason ?? '').trim() || 'blocked from Cyber Defense'
      const minutes = body.minutes === null || body.minutes === undefined ? null : Number(body.minutes)
      if (!ip) return json({ error: 'ip is required' }, 400)
      if (minutes !== null && (!Number.isFinite(minutes) || minutes <= 0)) return json({ error: 'minutes must be a positive number, or null for permanent' }, 400)
      await blockIp(env, ip, reason, authed, minutes)
      await logSecurityEvent(env, req, 'manual-block', 'blocked', `IP ${ip} blocked by ${authed} (${reason})`)
      await audit(env, authed, 'security.block', `IP ${ip} blocked (${reason})`)
      return json({ ok: true })
    }
    if (path === '/api/admin/security-blocks' && req.method === 'DELETE') {
      const id = url.searchParams.get('id')
      if (!id) return json({ error: 'id required' }, 400)
      await env.DB.prepare('UPDATE security_blocks SET active = ? WHERE id = ?').bind(0, Number(id)).run()
      await audit(env, authed, 'security.unblock', `block id ${id} lifted`)
      return json({ ok: true })
    }
    // Login brake state for the Cyber page: failures across ALL IPs in
    // the last 10 minutes, and whether sign-in is cool, slowing or paused.
    if (path === '/api/admin/login-brake' && req.method === 'GET') {
      const { failures, state } = await getLoginBrakeState(env)
      return json({ failuresLast10Min: failures, slowingAt: LOGIN_BRAKE_SLOW_AT, pauseAt: LOGIN_BRAKE_PAUSE_AT, state })
    }
    // Full security check: the live configuration, scored pass / warn /
    // fail. Nothing here is guessed — each check reads the real secret,
    // table or counter it names.
    if (path === '/api/admin/security-audit' && req.method === 'GET') {
      const checks: { id: string; label: string; status: 'pass' | 'warn' | 'fail'; detail: string }[] = []
      const push = (id: string, label: string, status: 'pass' | 'warn' | 'fail', detail: string) => checks.push({ id, label, status, detail })
      let hashSet = !!(env.ADMIN_PASSWORD_HASH && env.ADMIN_PASSWORD_HASH.length > 0)
      try {
        const authRow = await env.DB.prepare('SELECT password_hash FROM admin_auth WHERE id = 1').first<{ password_hash: string }>()
        if (authRow?.password_hash) hashSet = true
      } catch { /* admin_auth missing — the secret is the only source */ }
      push('admin-password', 'Admin password hash set', hashSet ? 'pass' : 'fail', hashSet ? 'A password hash is stored (Pages secret or D1).' : 'No admin password hash found — set ADMIN_PASSWORD_HASH or change the password in the admin.')
      push('session-secret', 'Admin session secret set', env.ADMIN_SESSION_SECRET ? 'pass' : 'fail', env.ADMIN_SESSION_SECRET ? 'Sessions are signed with ADMIN_SESSION_SECRET.' : 'ADMIN_SESSION_SECRET is not set — sessions cannot be verified.')
      push('config-signing', 'Config signing secret set', env.CONFIG_SIGNING_SECRET ? 'pass' : 'fail', env.CONFIG_SIGNING_SECRET ? 'Published app configs are HMAC-signed.' : 'CONFIG_SIGNING_SECRET is not set — config publishing refuses to sign.')
      const keeperLive = !!(env.KEEPER_WORKER_URL && env.KEEPER_RUN_KEY)
      push('keeper', 'Keeper Worker connected', keeperLive ? 'pass' : 'warn', keeperLive ? 'KEEPER_WORKER_URL and KEEPER_RUN_KEY are set — auto-sells can run.' : 'Keeper secrets are not set — locks cannot auto-sell until the keeper is deployed and connected.')
      try {
        const blocks = await env.DB.prepare('SELECT COUNT(*) AS n FROM security_blocks WHERE active = ?').bind(1).first<{ n: number }>()
        push('blocklist', 'Blocklist live', 'pass', `${blocks?.n ?? 0} IP${blocks?.n === 1 ? '' : 's'} currently blocked at the Worker.`)
      } catch {
        push('blocklist', 'Blocklist live', 'fail', 'security_blocks table missing — apply migration 0018.')
      }
      try {
        const failed = await env.DB.prepare("SELECT COUNT(*) AS n FROM security_events WHERE category = ? AND datetime(created_at) > datetime('now', '-1 day')").bind('login-failed').first<{ n: number }>()
        const n = failed?.n ?? 0
        push('failed-logins', 'Failed admin sign-ins (24h)', n === 0 ? 'pass' : n < 5 ? 'warn' : 'fail', n === 0 ? 'No failed admin sign-ins in the last 24 hours.' : `${n} failed admin sign-in${n === 1 ? '' : 's'} in the last 24 hours — check the Cyber feed for the source IPs.`)
      } catch {
        push('failed-logins', 'Failed admin sign-ins (24h)', 'fail', 'security_events table missing — apply migration 0018.')
      }
      // The global brake is the rotation-proof layer: it counts failures
      // from every IP, not one address. A non-cool state means an attack
      // is underway right now — the brake working, not a misconfiguration.
      const brake = await getLoginBrakeState(env)
      push(
        'login-brake',
        'Login brake (all IPs, 10 min)',
        brake.state === 'cool' ? 'pass' : 'warn',
        brake.state === 'cool'
          ? `${brake.failures} failed sign-ins in the last 10 minutes — sign-in is running normally.`
          : brake.state === 'slowing'
            ? `${brake.failures} failed sign-ins in the last 10 minutes — sign-in is slowed by 2s per attempt.`
            : `${brake.failures} failed sign-ins in the last 10 minutes — sign-in is PAUSED until the window slides past the failures.`,
      )
      const maint = await getMaintenanceState(env)
      push('maintenance', 'Maintenance mode', maint.enabled ? 'warn' : 'pass', maint.enabled ? `Maintenance mode is ON (${maint.scope}) — the app shows the maintenance screen.` : 'Maintenance mode is off.')
      return json({ checks })
    }
    // Contract watch: every deployed vault / adapter / feed, checked live
    // — does the address still hold code, and what are its latest
    // transactions? The explorer read is best-effort (some explorers
    // need an API key); a failed read reports "unavailable", never a
    // guessed "all clear".
    if (path === '/api/admin/contract-watch' && req.method === 'GET') {
      const { results: deps } = await env.DB.prepare('SELECT chain_id, address, env FROM deployments ORDER BY id DESC').all<{ chain_id: string; address: string; env: string }>()
      const { results: chainRows } = await env.DB.prepare('SELECT id, rpc_urls, explorer_url, vault_address FROM chains').all<{ id: string; rpc_urls: string; explorer_url: string; vault_address: string | null }>()
      const rpcByChain = new Map<string, { rpc: string; explorer: string }>()
      for (const c of chainRows ?? []) {
        rpcByChain.set(c.id, { rpc: String(c.rpc_urls ?? '').split(',')[0]?.trim() ?? '', explorer: String(c.explorer_url ?? '').replace(/\/$/, '') })
      }
      const seen = new Set<string>()
      const targets: { chainId: string; address: string; kind: string; env: string }[] = []
      for (const d of deps ?? []) {
        const key = `${d.chain_id}:${String(d.address).toLowerCase()}`
        if (seen.has(key)) continue
        seen.add(key)
        targets.push({ chainId: d.chain_id, address: d.address, kind: 'deployment', env: d.env ?? '' })
      }
      for (const c of chainRows ?? []) {
        if (!c.vault_address) continue
        const key = `${c.id}:${String(c.vault_address).toLowerCase()}`
        if (seen.has(key)) continue
        seen.add(key)
        targets.push({ chainId: c.id, address: c.vault_address, kind: 'vault', env: '' })
      }
      const contracts = await Promise.all(targets.map(async (t) => {
        const info = rpcByChain.get(t.chainId) ?? { rpc: '', explorer: '' }
        let hasCode: boolean | null = null
        let codeNote = ''
        if (info.rpc) {
          try {
            const r = await fetchWithTimeout(info.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getCode', params: [t.address, 'latest'] }) }, 6000)
            const body = (await r.json()) as { result?: string }
            hasCode = typeof body.result === 'string' && body.result !== '0x' && body.result.length > 2
            if (!hasCode) codeNote = 'No code at this address — the contract may have been self-destructed or the address is wrong.'
          } catch {
            codeNote = 'RPC unreachable — code check unavailable.'
          }
        } else {
          codeNote = 'No RPC configured for this chain.'
        }
        let recentTxCount: number | null = null
        let lastTxAt: string | null = null
        let txNote = ''
        if (info.explorer) {
          try {
            const r = await fetchWithTimeout(`${info.explorer}/api?module=account&action=txlist&address=${t.address}&page=1&offset=5&sort=desc`, {}, 6000)
            const body = (await r.json()) as { status?: string; result?: { hash?: string; timeStamp?: string }[]; message?: string }
            if (Array.isArray(body.result)) {
              const txs = body.result.filter((x) => x && typeof x.hash === 'string' && x.timeStamp)
              recentTxCount = txs.length
              const latest = txs[0]?.timeStamp ? Number(txs[0].timeStamp) * 1000 : null
              lastTxAt = latest ? new Date(latest).toISOString() : null
            } else {
              txNote = body.message ? `Explorer: ${body.message}` : 'Explorer returned no transactions.'
            }
          } catch {
            txNote = 'Explorer unreachable — recent transactions unavailable.'
          }
        } else {
          txNote = 'No explorer configured for this chain.'
        }
        return { ...t, hasCode, codeNote, recentTxCount, lastTxAt, txNote, checkedAt: new Date().toISOString() }
      }))
      return json({ contracts })
    }

    // ---- Fees and Limits (versioned) ----
    if (path === '/api/admin/fees' && req.method === 'GET') {
      const latest = await getLatestFees(env)
      if (!latest.fees) return json({ fees: null, note: 'No fee config published yet. Defaults apply in the app until you save one.' })
      return json({ fees: latest.fees, version: latest.version, publishedBy: latest.publishedBy, publishedAt: latest.publishedAt })
    }
    if (path === '/api/admin/fees' && req.method === 'POST') {
      const body = await readJson(req)
      const { config, errors } = validateFeePayload(body)
      if (!config) return json({ error: 'invalid fee config', details: errors }, 400)
      const maxRow = await env.DB.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM fee_versions').first<{ v: number }>()
      const version = (maxRow?.v ?? 0) + 1
      await env.DB.prepare('INSERT INTO fee_versions (version, payload_json, published_by) VALUES (?, ?, ?)').bind(version, JSON.stringify(config), authed).run()
      // The global fee recipient is also kept in admin_settings so it is
      // served in /api/sync as fees.feeRecipient (and so new Deploy
      // Presets can default to it) even for configs published before
      // the field existed. Blank clears it.
      await setSetting(env, 'fee_recipient', config.feeRecipient ?? '')
      await bumpSync(env)
      await audit(env, authed, 'fees.publish', `fee config v${version} published (auto-sell fee ${config.autoSellFeePct}%)`)
      return json({ ok: true, version, fees: config }, 201)
    }
    if (path === '/api/admin/fees/history' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT id, version, payload_json, published_by, created_at FROM fee_versions ORDER BY version DESC LIMIT 20').all()
      return json({ history: results ?? [] })
    }

    // ---- API Keys (migration 0021) ----
    // Named secrets the Worker uses server-side (e.g. the Circle API
    // key). Values are AES-GCM encrypted with a key derived from
    // CONFIG_SIGNING_SECRET and are NEVER returned: list responses
    // carry only the name + masked hint. A key named `circle` takes
    // precedence over the CIRCLE_API_KEY Pages secret for Circle calls.
    if (path === '/api/admin/api-keys' && req.method === 'GET') {
      let keys: unknown[] = []
      try {
        const { results } = await env.DB.prepare('SELECT id, name, hint, updated_at, updated_by FROM api_keys ORDER BY name').all()
        keys = results ?? []
      } catch {
        keys = [] // Table missing (migration not applied yet) reads as empty.
      }
      return json({ keys })
    }
    if (path === '/api/admin/api-keys' && req.method === 'POST') {
      const body = await readJson(req)
      const name = String(body.name ?? '').trim()
      const value = String(body.value ?? '')
      const nameError = validateApiKeyName(name)
      if (nameError) return json({ error: nameError }, 400)
      if (!value || value.length > 2000) return json({ error: 'value is required (max 2000 characters)' }, 400)
      if (!env.CONFIG_SIGNING_SECRET) {
        return json({ error: 'CONFIG_SIGNING_SECRET is not set. Set it with: wrangler pages secret put CONFIG_SIGNING_SECRET --project-name stelix-admin. API keys are never stored unencrypted, so nothing was saved.' }, 503)
      }
      const key = await deriveApiKeyEncryptionKey(env.CONFIG_SIGNING_SECRET)
      const encrypted = await encryptApiKeyValue(key, value)
      const hint = maskApiKeyHint(value)
      await env.DB.prepare(
        `INSERT INTO api_keys (name, hint, value, updated_by, updated_at) VALUES (?, ?, ?, ?, datetime('now'))
         ON CONFLICT(name) DO UPDATE SET hint = excluded.hint, value = excluded.value, updated_by = excluded.updated_by, updated_at = datetime('now')`,
      ).bind(name, hint, encrypted, authed).run()
      await audit(env, authed, 'api_key.save', `API key "${name}" saved (encrypted at rest; the value is never logged or returned)`)
      return json({ ok: true, name, hint }, 201)
    }
    if (path === '/api/admin/api-keys' && req.method === 'DELETE') {
      const id = url.searchParams.get('id')
      if (!id) return json({ error: 'id required' }, 400)
      const row = await env.DB.prepare('SELECT name FROM api_keys WHERE id = ?').bind(Number(id)).first<{ name: string }>()
      await env.DB.prepare('DELETE FROM api_keys WHERE id = ?').bind(Number(id)).run()
      await audit(env, authed, 'api_key.delete', `API key "${row?.name ?? id}" deleted`)
      return json({ ok: true })
    }

    // ---- Stelix Pool (STX/USDC on Arc Mainnet) ----
    // Derives the pool address from the Uniswap V3 factory
    // (Factory.getPool, fee tier 3000 = 0.3%) on the Arc Mainnet RPC
    // from Chain Manager, then reads slot0 (price), liquidity and
    // token0/token1 from the pool. The factory address is verified
    // with eth_getCode before any read is trusted; when getPool
    // returns the zero address the pool simply does not exist yet.
    if (path === '/api/admin/pool' && req.method === 'GET') {
      const chain = await env.DB.prepare('SELECT * FROM chains WHERE id = ?').bind('arc-mainnet').first<ChainRow>()
      if (!chain) return json({ error: 'Arc Mainnet is not in Chain Manager — add it before checking the pool.' }, 404)
      const rpcUrl = (chain.rpc_urls.split(',')[0] ?? '').trim()
      if (!rpcUrl) return json({ error: 'Arc Mainnet has no RPC URL configured in Chain Manager.' }, 400)
      const usdcAddress = (chain.stablecoin_address ?? '').toLowerCase()
      const usdcDecimals = typeof chain.stablecoin_decimals === 'number' ? chain.stablecoin_decimals : 6
      // STX is resolved at runtime from the admin's own records — the
      // address is NEVER hardcoded here. The old STX (fixed 1,000,000
      // supply, no mint) cannot grow, so a NEW STX token is being
      // deployed from the Launchpad; until it exists and is registered,
      // the pool view says so plainly instead of reading a dead
      // address. Registry first, then the latest STX launch record.
      let stx: { address: string; decimals: number; source: 'registry' | 'launchpad' } | null = null
      try {
        const stxRow = await env.DB.prepare('SELECT address, decimals FROM tokens WHERE chain_id = ? AND symbol = ?').bind('arc-mainnet', 'STX').first<{ address: string; decimals: number }>()
        if (stxRow?.address) {
          stx = { address: stxRow.address.toLowerCase(), decimals: stxRow.decimals, source: 'registry' }
        }
      } catch { /* registry read failed — try the launch record */ }
      if (!stx) {
        try {
          const launchRow = await env.DB.prepare("SELECT token_address, token_decimals FROM launches WHERE chain_id = ? AND token_symbol = ? AND token_address IS NOT NULL AND token_address != '' ORDER BY id DESC LIMIT 1").bind('arc-mainnet', 'STX').first<{ token_address: string; token_decimals: number }>()
          if (launchRow?.token_address) {
            stx = { address: launchRow.token_address.toLowerCase(), decimals: launchRow.token_decimals, source: 'launchpad' }
          }
        } catch { /* no launch record — no STX configured yet */ }
      }
      const checkedAt = new Date().toISOString()
      const explorerBase = chain.explorer_url.replace(/\/$/, '')
      const base = {
        ok: true, chain: 'arc-mainnet',
        stx: { address: stx?.address ?? null, decimals: stx?.decimals ?? null, source: stx?.source ?? null },
        usdc: { address: usdcAddress, decimals: usdcDecimals },
        factory: UNISWAP_V3_FACTORY_ARC_MAINNET,
        factoryVerified: false,
        poolAddress: null as string | null,
        exists: false,
        token0: null as string | null,
        token1: null as string | null,
        tick: null as number | null,
        priceUsdcPerStx: null as string | null,
        priceStxPerUsdc: null as string | null,
        liquidityRaw: null as string | null,
        explorerUrl: null as string | null,
        checkedAt,
        note: '',
      }
      if (!stx) {
        return json({
          ...base,
          note: 'No STX token is configured yet — the new STX token has not been deployed and registered. Deploy it from the Launchpad and register it in the Token Registry, and the pool view will pick it up with no code change.',
        })
      }
      const stxAddress = stx.address
      const stxDecimals = stx.decimals
      let factoryHasCode = false
      try {
        const code = await rpcCall(rpcUrl, 'eth_getCode', [UNISWAP_V3_FACTORY_ARC_MAINNET, 'latest'])
        factoryHasCode = typeof code === 'string' && code !== '0x' && code.length > 2
      } catch { factoryHasCode = false }
      if (!factoryHasCode) {
        return json({ ...base, note: 'The Uniswap V3 factory address holds no code on Arc Mainnet (or the Arc RPC was unreachable) — the pool address could not be verified. Check the factory address and the Arc RPC, then refresh.' })
      }
      let poolAddress: string
      try {
        const raw = await ethCall(rpcUrl, UNISWAP_V3_FACTORY_ARC_MAINNET, getPoolCalldata(stxAddress, usdcAddress, STX_USDC_FEE_TIER))
        poolAddress = decodePoolAddress(raw)
      } catch {
        return json({ error: 'Arc RPC unreachable — could not read the pool address from the factory.' }, 502)
      }
      if (poolAddress === '0x0000000000000000000000000000000000000000') {
        return json({
          ...base,
          factoryVerified: true,
          note: 'No STX/USDC pool exists on Arc Mainnet yet — Factory.getPool returned the zero address for fee tier 0.3%. STX has no DEX pool today; it lives only in the token registry until liquidity is added.',
        })
      }
      let poolHasCode = false
      try {
        const code = await rpcCall(rpcUrl, 'eth_getCode', [poolAddress, 'latest'])
        poolHasCode = typeof code === 'string' && code !== '0x' && code.length > 2
      } catch { poolHasCode = false }
      if (!poolHasCode) {
        return json({ ...base, factoryVerified: true, poolAddress, note: 'The factory returned a pool address, but no contract code exists there — the address is not trusted. The factory or the RPC may be returning stale data.' })
      }
      let slot0Raw: string
      let liquidityRaw: string
      let token0Raw: string
      let token1Raw: string
      try {
        ;[slot0Raw, liquidityRaw, token0Raw, token1Raw] = await Promise.all([
          ethCall(rpcUrl, poolAddress, '0x3850c7bd'),
          ethCall(rpcUrl, poolAddress, '0x1a686502'),
          ethCall(rpcUrl, poolAddress, '0x0dfe1681'),
          ethCall(rpcUrl, poolAddress, '0xd21220a7'),
        ])
      } catch {
        return json({ error: 'Arc RPC unreachable — the pool address was found but its price and liquidity could not be read.' }, 502)
      }
      const slot0 = decodeSlot0(slot0Raw)
      const liquidity = decodeUint128(liquidityRaw)
      const token0 = decodePoolAddress(token0Raw)
      const token1 = decodePoolAddress(token1Raw)
      if (!slot0 || liquidity === null) {
        return json({ ...base, factoryVerified: true, poolAddress, note: 'The pool contract did not return readable slot0 / liquidity data — the price is unavailable right now.' })
      }
      const token0IsUsdc = token0.toLowerCase() === usdcAddress
      const dec0 = token0IsUsdc ? usdcDecimals : stxDecimals
      const dec1 = token0IsUsdc ? stxDecimals : usdcDecimals
      const prices = poolPrices(slot0.sqrtPriceX96, dec0, dec1, token0IsUsdc)
      return json({
        ...base,
        factoryVerified: true,
        poolAddress,
        exists: true,
        token0,
        token1,
        tick: slot0.tick,
        priceUsdcPerStx: prices.priceUsdcPerStx,
        priceStxPerUsdc: prices.priceStxPerUsdc,
        liquidityRaw: liquidity.toString(),
        explorerUrl: `${explorerBase}/address/${poolAddress}`,
        note: 'Live on-chain read from the Uniswap V3 pool on Arc Mainnet. Liquidity is the pool’s active V3 liquidity value, not token balances.',
      })
    }

    // ---- Announcements ----
    if (path === '/api/admin/announcements' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM announcements ORDER BY created_at DESC, id DESC LIMIT 50').all()
      return json({ announcements: results ?? [] })
    }
    if (path === '/api/admin/announcements' && req.method === 'POST') {
      const body = await readJson(req)
      const title = String(body.title ?? '').trim()
      const message = String(body.message ?? '').trim()
      const audience = String(body.audience ?? 'all')
      const expiresAt = body.expiresAt ? String(body.expiresAt) : null
      if (!title || !message) return json({ error: 'title and message are required' }, 400)
      if (!['all', 'arc', 'bnb', 'base', 'ethereum', 'polygon', 'solana'].includes(audience)) return json({ error: 'invalid audience' }, 400)
      const run = await env.DB.prepare(
        'INSERT INTO announcements (title, message, audience, expires_at) VALUES (?, ?, ?, ?)',
      ).bind(title, message, audience, expiresAt).run()
      await bumpSync(env)
      await audit(env, authed, 'announcement.publish', `"${title}" to ${audience}`)
      const id = (run as unknown as { meta?: { last_row_id?: number } }).meta?.last_row_id ?? null
      return json({ ok: true, id }, 201)
    }
    if (path === '/api/admin/announcements' && req.method === 'DELETE') {
      const id = url.searchParams.get('id')
      if (!id) return json({ error: 'id required' }, 400)
      await env.DB.prepare('DELETE FROM announcements WHERE id = ?').bind(Number(id)).run()
      await bumpSync(env)
      await audit(env, authed, 'announcement.delete', `announcement id ${id} deleted`)
      return json({ ok: true })
    }

    // ---- Push notifications (migration 0024) ----
    // POST /api/admin/notifications/send stores the broadcast as
    // 'queued', then sends it server-side to the Expo Push API in
    // chunks of at most 100 messages. Tickets that come back
    // DeviceNotRegistered (or not a valid token) disable that device
    // row so it is never retried. The row is then updated with the
    // sent/failed counts, a final status and sent_at. No new secret:
    // the Expo Push API needs no auth key for sending to tokens.
    // Target 'chain' currently reaches every enabled device: a device
    // row carries no chain (the wallet registers one token per install,
    // not per chain), so there is nothing to filter on yet.
    if (path === '/api/admin/notifications/send' && req.method === 'POST') {
      const body = await readJson(req)
      const title = String(body.title ?? '').trim()
      const message = String(body.body ?? '').trim()
      const targetType = String(body.targetType ?? 'all')
      const targetValue = body.targetValue ? String(body.targetValue).trim() : null
      if (!title) return json({ error: 'title is required' }, 400)
      if (title.length > PUSH_TITLE_MAX) return json({ error: `title must be ${PUSH_TITLE_MAX} characters or fewer` }, 400)
      if (!message) return json({ error: 'body is required' }, 400)
      if (message.length > PUSH_BODY_MAX) return json({ error: `body must be ${PUSH_BODY_MAX} characters or fewer` }, 400)
      if (!['all', 'wallet', 'chain'].includes(targetType)) return json({ error: "targetType must be 'all', 'wallet' or 'chain'" }, 400)
      if (targetType === 'wallet') {
        if (!targetValue || !isAddress(targetValue.toLowerCase())) return json({ error: 'targetValue must be a wallet 0x address when targetType is wallet' }, 400)
      }
      if (targetType === 'chain') {
        if (!targetValue || targetValue.length > 64) return json({ error: 'targetValue must be a chain id when targetType is chain' }, 400)
      }
      const now = new Date().toISOString()
      const storedValue = targetType === 'all' ? null : targetType === 'wallet' ? targetValue!.toLowerCase() : targetValue
      const run = await env.DB.prepare(
        "INSERT INTO notifications (title, body, target_type, target_value, status, sent_count, failed_count, created_at, created_by) VALUES (?, ?, ?, ?, 'queued', 0, 0, ?, ?)",
      ).bind(title, message, targetType, storedValue, now, authed).run()
      const notificationId = (run as unknown as { meta?: { last_row_id?: number } }).meta?.last_row_id ?? null
      let devices: DeviceTokenRow[]
      if (targetType === 'wallet') {
        const { results } = await env.DB.prepare('SELECT * FROM device_tokens WHERE enabled = ? AND wallet_address = ?').bind(1, storedValue).all<DeviceTokenRow>()
        devices = results ?? []
      } else {
        const { results } = await env.DB.prepare('SELECT * FROM device_tokens WHERE enabled = ?').bind(1).all<DeviceTokenRow>()
        devices = results ?? []
      }
      let sentCount = 0
      let failedCount = 0
      let disabledCount = 0
      for (let i = 0; i < devices.length; i += EXPO_PUSH_CHUNK_SIZE) {
        const chunk = devices.slice(i, i + EXPO_PUSH_CHUNK_SIZE)
        const tickets = await sendExpoPushChunk(chunk.map((d) => ({ to: d.expo_push_token, title, body: message })))
        if (tickets === null || tickets.length !== chunk.length) {
          // Transport failure or a malformed reply: the whole chunk
          // counts as failed, and the next chunk still goes out.
          failedCount += chunk.length
          continue
        }
        for (let j = 0; j < chunk.length; j++) {
          const ticket = tickets[j]
          if (ticket.status === 'ok') {
            sentCount += 1
          } else {
            failedCount += 1
            if (expoTicketIsDeadToken(ticket)) {
              await env.DB.prepare('UPDATE device_tokens SET enabled = ? WHERE id = ?').bind(0, chunk[j].id).run()
              disabledCount += 1
            }
          }
        }
      }
      const finalStatus = failedCount === 0 ? 'sent' : sentCount === 0 ? 'failed' : 'partial'
      if (notificationId !== null) {
        await env.DB.prepare('UPDATE notifications SET status = ?, sent_count = ?, failed_count = ?, sent_at = ? WHERE id = ?').bind(finalStatus, sentCount, failedCount, now, notificationId).run()
      }
      await audit(env, authed, 'notification.send', `push "${title}" to ${targetType}${storedValue ? ` ${storedValue}` : ''}: ${sentCount} sent, ${failedCount} failed, ${disabledCount} dead tokens disabled`)
      return json({
        ok: true,
        id: notificationId,
        status: finalStatus,
        sentCount,
        failedCount,
        totalDevices: devices.length,
        disabledTokens: disabledCount,
        note: devices.length === 0 ? 'No enabled devices matched the target — nothing was sent.' : undefined,
      })
    }
    if (path === '/api/admin/notifications' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM notifications ORDER BY created_at DESC, id DESC LIMIT 50').all()
      return json({ notifications: results ?? [] })
    }
    if (path === '/api/admin/push/devices' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM device_tokens ORDER BY created_at DESC, id DESC LIMIT 100').all<DeviceTokenRow>()
      const devices = (results ?? []).map((d) => ({
        id: d.id,
        platform: d.platform,
        wallet_address: shortenWallet(d.wallet_address),
        expo_push_token: truncatePushToken(d.expo_push_token),
        enabled: d.enabled === 1 ? 1 : 0,
        app_version: d.app_version,
        last_seen_at: d.last_seen_at ?? d.created_at ?? null,
        created_at: d.created_at,
      }))
      return json({ devices })
    }

    // POST /api/admin/push/devices/:id/enabled — flip one device's push
    // on/off from the Notifications page (added with the page; worker 2
    // built the send/history/devices endpoints but not this one). The
    // admin session gate above applies. Only the truncated token is
    // ever returned by the devices list, so toggling by id never
    // exposes a full token.
    const pushDeviceEnabledMatch = /^\/api\/admin\/push\/devices\/(\d+)\/enabled$/.exec(path)
    if (pushDeviceEnabledMatch && req.method === 'POST') {
      const body = await readJson(req)
      const enabled = body.enabled === 1 || body.enabled === true
        ? 1
        : body.enabled === 0 || body.enabled === false
          ? 0
          : null
      if (enabled === null) return json({ error: 'enabled must be 0 or 1' }, 400)
      const id = Number(pushDeviceEnabledMatch[1])
      const row = await env.DB.prepare('SELECT * FROM device_tokens WHERE id = ?').bind(id).first()
      if (!row) return json({ error: 'device not found' }, 404)
      await env.DB.prepare('UPDATE device_tokens SET enabled = ? WHERE id = ?').bind(enabled, id).run()
      await audit(env, authed, 'push.device.enabled', `device ${id} push ${enabled === 1 ? 'enabled' : 'disabled'}`)
      return json({ ok: true, id, enabled })
    }

    // ---- App Releases ----
    // POST publishes a new app version; the wallet shows it as an update
    // prompt on its next sync (/api/sync carries the latest row as
    // `appUpdate`). force = users cannot dismiss the prompt. The URL is
    // the download link (EAS build / store link) — the wallet opens it,
    // it never downloads in-app.
    if (path === '/api/admin/releases' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM app_releases ORDER BY id DESC LIMIT 50').all()
      return json({ releases: results ?? [] })
    }
    if (path === '/api/admin/releases' && req.method === 'POST') {
      const body = await readJson(req)
      const version = String(body.version ?? '').trim()
      const notes = String(body.notes ?? '').trim()
      const url = String(body.url ?? '').trim()
      const force = body.force === true || body.force === 1
      if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) return json({ error: 'version must look like X.Y.Z (e.g. 2.1.0)' }, 400)
      if (!/^https?:\/\/.+/.test(url)) return json({ error: 'url must be an http(s) URL' }, 400)
      if (notes.length > 2000) return json({ error: 'notes must be 2000 characters or fewer' }, 400)
      const run = await env.DB.prepare(
        'INSERT INTO app_releases (version, notes, url, force) VALUES (?, ?, ?, ?)',
      ).bind(version, notes || null, url, force ? 1 : 0).run()
      await bumpSync(env)
      await audit(env, authed, 'release.publish', `app release ${version} published${force ? ' (forced)' : ''}`)
      const id = (run as unknown as { meta?: { last_row_id?: number } }).meta?.last_row_id ?? null
      return json({ ok: true, id }, 201)
    }
    // PATCH /api/admin/releases/:id — edit a published release in
    // place (Releases page Edit button). Same server-side validation
    // as publish: version must look like X.Y.Z, url must be http(s),
    // notes at most 2000 characters. Only the fields sent are changed.
    // DELETE /api/admin/releases/:id — remove a release. Deleting the
    // live (latest) release falls back cleanly: getLatestAppRelease
    // reads `ORDER BY id DESC LIMIT 1` and returns null when no rows
    // remain, so /api/sync then serves appUpdate: null ("no release")
    // instead of a stale version — no special-casing needed here, the
    // bumpSync below just makes the wallet pick it up on its next sync.
    const releaseIdMatch = /^\/api\/admin\/releases\/(\d+)$/.exec(path)
    if (releaseIdMatch && req.method === 'PATCH') {
      const id = Number(releaseIdMatch[1])
      const body = await readJson(req)
      const row = await env.DB.prepare('SELECT * FROM app_releases WHERE id = ?').bind(id).first<{ version: string }>()
      if (!row) return json({ error: 'release not found' }, 404)
      const sets: string[] = []
      const values: unknown[] = []
      const set = (col: string, v: unknown) => { sets.push(`${col} = ?`); values.push(v) }
      if (body.version !== undefined) {
        const version = String(body.version).trim()
        if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) return json({ error: 'version must look like X.Y.Z (e.g. 2.1.0)' }, 400)
        set('version', version)
      }
      if (body.notes !== undefined) {
        const notes = String(body.notes).trim()
        if (notes.length > 2000) return json({ error: 'notes must be 2000 characters or fewer' }, 400)
        set('notes', notes || null)
      }
      if (body.url !== undefined) {
        const url = String(body.url).trim()
        if (!/^https?:\/\/.+/.test(url)) return json({ error: 'url must be an http(s) URL' }, 400)
        set('url', url)
      }
      if (body.force !== undefined) {
        if (body.force !== true && body.force !== false && body.force !== 0 && body.force !== 1) {
          return json({ error: 'force must be true or false' }, 400)
        }
        set('force', body.force === true || body.force === 1 ? 1 : 0)
      }
      if (sets.length === 0) return json({ error: 'nothing to update' }, 400)
      await env.DB.prepare(`UPDATE app_releases SET ${sets.join(', ')} WHERE id = ?`).bind(...values, id).run()
      await bumpSync(env)
      await audit(env, authed, 'release.update', `app release id ${id} updated: ${sets.join(', ')}`)
      return json({ ok: true })
    }
    if (releaseIdMatch && req.method === 'DELETE') {
      const id = Number(releaseIdMatch[1])
      const row = await env.DB.prepare('SELECT * FROM app_releases WHERE id = ?').bind(id).first<{ version: string }>()
      if (!row) return json({ error: 'release not found' }, 404)
      await env.DB.prepare('DELETE FROM app_releases WHERE id = ?').bind(id).run()
      await bumpSync(env)
      await audit(env, authed, 'release.delete', `app release ${row.version} (id ${id}) deleted`)
      return json({ ok: true })
    }

    // ---- RPC Nodes (migration 0025) ----
    // Admin-managed RPC endpoints per chain, for the wallet's on-chain
    // history fetches. The wallet tries a chain's ENABLED nodes in
    // sort_order and falls back to its built-in public RPCs when a
    // chain has none — so a node here is a failover, never a single
    // point of failure, and an empty table changes nothing. GET serves
    // every node (enabled and disabled) for the Nodes page; /api/sync
    // serves only the enabled ones. Every write bumps the sync version
    // so the wallet picks the new list up within ~45s.
    if (path === '/api/admin/nodes' && req.method === 'GET') {
      const { results } = await env.DB.prepare(
        'SELECT * FROM rpc_nodes ORDER BY chain_id, sort_order, id',
      ).all()
      const nodes = (results ?? []).map(parseRpcNodeRow).filter((n): n is RpcNodeRow => n !== null)
      return json({ nodes })
    }
    if (path === '/api/admin/nodes' && req.method === 'POST') {
      const body = await readJson(req)
      const { node, errors } = validateRpcNodeInput(body)
      if (!node) return json({ error: errors.join(' ') }, 400)
      const chainRow = await env.DB.prepare('SELECT id FROM chains WHERE id = ?').bind(node.chainId).first<{ id: string }>()
      if (!chainRow) return json({ error: `unknown chain '${node.chainId}' — pick a chain from the Chain Manager` }, 400)
      const maxRow = await env.DB.prepare('SELECT MAX(sort_order) AS m FROM rpc_nodes WHERE chain_id = ?').bind(node.chainId).first<{ m: number | null }>()
      const sortOrder = (maxRow?.m ?? -1) + 1
      try {
        const run = await env.DB.prepare(
          'INSERT INTO rpc_nodes (chain_id, url, label, enabled, sort_order) VALUES (?, ?, ?, 1, ?)',
        ).bind(node.chainId, node.url, node.label, sortOrder).run()
        await bumpSync(env)
        await audit(env, authed, 'rpc_node.add', `RPC node added for ${node.chainId}: ${node.url}${node.label ? ` (${node.label})` : ''}`)
        const id = (run as unknown as { meta?: { last_row_id?: number } }).meta?.last_row_id ?? null
        return json({ ok: true, id }, 201)
      } catch {
        return json({ error: 'that URL is already added for this chain' }, 400)
      }
    }
    const nodeIdMatch = /^\/api\/admin\/nodes\/(\d+)$/.exec(path)
    if (nodeIdMatch && req.method === 'PATCH') {
      const id = Number(nodeIdMatch[1])
      const existing = await env.DB.prepare('SELECT * FROM rpc_nodes WHERE id = ?').bind(id).first<Record<string, unknown>>()
      if (!existing) return json({ error: 'node not found' }, 404)
      const body = await readJson(req)
      const { patch, errors } = validateRpcNodePatch(body)
      if (!patch) return json({ error: errors.join(' ') }, 400)
      const chainId = String(existing.chain_id)
      // Move up/down: swap sort_order with the neighbour in the same
      // chain, so the try order changes without renumbering the list.
      if (patch.move) {
        const dir = patch.move === 'up' ? -1 : 1
        const neighbour = await env.DB.prepare(
          `SELECT * FROM rpc_nodes WHERE chain_id = ? AND ${dir < 0 ? 'sort_order < ?' : 'sort_order > ?'} ORDER BY sort_order ${dir < 0 ? 'DESC' : 'ASC'} LIMIT 1`,
        ).bind(chainId, Number(existing.sort_order)).first<Record<string, unknown>>()
        if (!neighbour) return json({ error: patch.move === 'up' ? 'already first for this chain' : 'already last for this chain' }, 400)
        await env.DB.prepare('UPDATE rpc_nodes SET sort_order = ? WHERE id = ?').bind(Number(neighbour.sort_order), id).run()
        await env.DB.prepare('UPDATE rpc_nodes SET sort_order = ? WHERE id = ?').bind(Number(existing.sort_order), Number(neighbour.id)).run()
        await bumpSync(env)
        await audit(env, authed, 'rpc_node.move', `RPC node id ${id} moved ${patch.move} on ${chainId}`)
        return json({ ok: true })
      }
      const sets: string[] = []
      const values: unknown[] = []
      const set = (col: string, v: unknown) => { sets.push(`${col} = ?`); values.push(v) }
      if (patch.url !== undefined) set('url', patch.url)
      if (patch.label !== undefined) set('label', patch.label)
      if (patch.enabled !== undefined) set('enabled', patch.enabled ? 1 : 0)
      if (patch.sortOrder !== undefined) set('sort_order', patch.sortOrder)
      if (sets.length === 0) return json({ error: 'nothing to update' }, 400)
      try {
        await env.DB.prepare(`UPDATE rpc_nodes SET ${sets.join(', ')} WHERE id = ?`).bind(...values, id).run()
      } catch {
        return json({ error: 'that URL is already added for this chain' }, 400)
      }
      await bumpSync(env)
      await audit(env, authed, 'rpc_node.update', `RPC node id ${id} on ${chainId} updated: ${sets.join(', ')}`)
      return json({ ok: true })
    }
    if (nodeIdMatch && req.method === 'DELETE') {
      const id = Number(nodeIdMatch[1])
      const existing = await env.DB.prepare('SELECT * FROM rpc_nodes WHERE id = ?').bind(id).first<Record<string, unknown>>()
      if (!existing) return json({ error: 'node not found' }, 404)
      await env.DB.prepare('DELETE FROM rpc_nodes WHERE id = ?').bind(id).run()
      await bumpSync(env)
      await audit(env, authed, 'rpc_node.delete', `RPC node id ${id} on ${existing.chain_id} removed: ${existing.url}`)
      return json({ ok: true })
    }

    // ---- Maintenance Mode ----
    // GET returns the current state; POST sets it. Scope 'all' shows a
    // full maintenance screen in the wallet, scope 'wallet' shows a banner
    // and blocks on-chain actions while still allowing browsing. Either
    // scope blocks signing. The admin portal itself is never blocked by
    // this flag, so maintenance can always be switched off from here.
    if (path === '/api/admin/maintenance' && req.method === 'GET') {
      return json({ maintenance: await getMaintenanceState(env) })
    }
    if (path === '/api/admin/maintenance' && req.method === 'POST') {
      const body = await readJson(req)
      const enabled = body.enabled === true
      const message = String(body.message ?? '').trim()
      const scope = String(body.scope ?? 'wallet')
      if (!['all', 'wallet'].includes(scope)) return json({ error: "scope must be 'all' or 'wallet'" }, 400)
      if (message.length > 500) return json({ error: 'message must be 500 characters or fewer' }, 400)
      if (enabled && message === '') return json({ error: 'message is required while maintenance is on — the wallet shows it to users' }, 400)
      const existing = await env.DB.prepare('SELECT id FROM maintenance WHERE id = 1').first<{ id: number }>()
      if (existing) {
        await env.DB.prepare("UPDATE maintenance SET enabled = ?, message = ?, scope = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?").bind(enabled ? 1 : 0, message, scope, authed, 1).run()
      } else {
        await env.DB.prepare('INSERT INTO maintenance (id, enabled, message, scope, updated_by) VALUES (?, ?, ?, ?, ?)').bind(1, enabled ? 1 : 0, message, scope, authed).run()
      }
      await bumpSync(env)
      await audit(env, authed, enabled ? 'maintenance.on' : 'maintenance.off', enabled ? `Maintenance ON (${scope}): "${message}"` : 'Maintenance OFF')
      return json({ ok: true, maintenance: await getMaintenanceState(env) })
    }

    // ---- Network mode (Testnet / Mainnet switch) ----
    // Global mode the wallet follows in real time via /api/sync. null =
    // never set: the wallet shows all networks, as before. Flipping the
    // mode does NOT deploy a vault, does NOT bypass the mainnet gate, and
    // does NOT make locks/swaps go live on mainnet — a mainnet chain with
    // no vault still refuses honestly in the wallet.
    if (path === '/api/admin/network-mode' && req.method === 'GET') {
      return json({ networkMode: await getNetworkMode(env) })
    }
    if (path === '/api/admin/network-mode' && req.method === 'POST') {
      const body = await readJson(req)
      const mode = body.mode === null || body.mode === undefined ? null : String(body.mode)
      if (mode !== null && mode !== 'testnet' && mode !== 'mainnet') {
        return json({ error: "mode must be 'testnet', 'mainnet' or null (all networks)" }, 400)
      }
      const existing = await env.DB.prepare('SELECT id FROM network_mode WHERE id = 1').first<{ id: number }>()
      if (existing) {
        await env.DB.prepare("UPDATE network_mode SET mode = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?").bind(mode, authed, 1).run()
      } else {
        await env.DB.prepare('INSERT INTO network_mode (id, mode, updated_by) VALUES (?, ?, ?)').bind(1, mode, authed).run()
      }
      await bumpSync(env)
      await audit(env, authed, 'network_mode.set', mode === null ? 'Network mode cleared — wallet shows all networks' : `Network mode set to ${mode} — wallet follows on next sync`)
      return json({ ok: true, networkMode: await getNetworkMode(env) })
    }

    // ---- History + Discover source settings ----
    // GET/POST /api/admin/history-settings (admin session required).
    // The four fields live in admin_settings (migration 0016, no new
    // migration) and are served to the wallet in /api/sync as
    // smcDaoWallet / historyRpcEndpoint / historyCacheEnabled /
    // historyMode. POST accepts a partial update — only the keys present
    // are changed. Blank/null clears the SMC DAO wallet or the RPC
    // endpoint (the row is deleted, so /api/sync serves null). Every
    // save bumps the sync version, so the wallet picks it up within
    // ~45s. The SMC DAO wallet is labelled only as the SMC DAO wallet.
    if (path === '/api/admin/history-settings' && req.method === 'GET') {
      return json({ ok: true, ...(await getHistorySettings(env)) })
    }
    if (path === '/api/admin/history-settings' && req.method === 'POST') {
      const body = await readJson(req)
      const { settings, errors } = validateHistorySettingsInput(body)
      if (!settings) return json({ error: errors[0] ?? 'invalid settings', details: errors }, 400)
      if ('smcDaoWallet' in settings) {
        const smc = settings.smcDaoWallet
        if (smc === null) await deleteSetting(env, HISTORY_SETTING_KEYS.smcDaoWallet)
        else if (smc !== undefined) await setSetting(env, HISTORY_SETTING_KEYS.smcDaoWallet, smc)
      }
      if ('historyRpcEndpoint' in settings) {
        const rpc = settings.historyRpcEndpoint
        if (rpc === null) await deleteSetting(env, HISTORY_SETTING_KEYS.historyRpcEndpoint)
        else if (rpc !== undefined) await setSetting(env, HISTORY_SETTING_KEYS.historyRpcEndpoint, rpc)
      }
      if ('historyCacheEnabled' in settings) {
        await setSetting(env, HISTORY_SETTING_KEYS.historyCacheEnabled, settings.historyCacheEnabled ? '1' : '0')
      }
      if ('historyMode' in settings) {
        const mode = settings.historyMode
        if (mode !== undefined) await setSetting(env, HISTORY_SETTING_KEYS.historyMode, mode)
      }
      await bumpSync(env)
      const saved = await getHistorySettings(env)
      await audit(env, authed, 'history_settings.set', `History settings saved — SMC DAO wallet ${saved.smcDaoWallet ? 'set' : 'cleared'}, RPC ${saved.historyRpcEndpoint ? 'set' : 'default'}, cache ${saved.historyCacheEnabled ? 'on' : 'off'}, mode ${saved.historyMode}`)
      return json({ ok: true, ...saved })
    }

    // ---- Circle ARC token gate ----
    // GET/POST /api/admin/circle-arc (admin session required). The two
    // fields live in admin_settings (migration 0016, no new migration)
    // and are served to the wallet in /api/sync as circleArcEnabled /
    // circleArcAddress. POST accepts a partial update — only the keys
    // present are changed. Blank/null clears the address (the row is
    // deleted, so /api/sync serves null). Every save bumps the sync
    // version, so the wallet picks it up within ~45s. ARC has NOT
    // launched: the wallet lists ARC only when the switch is on AND a
    // valid contract address is saved — the address must come from the
    // Circle / Arc docs at launch.
    if (path === '/api/admin/circle-arc' && req.method === 'GET') {
      return json({ ok: true, ...(await getCircleArcSettings(env)) })
    }
    if (path === '/api/admin/circle-arc' && req.method === 'POST') {
      const body = await readJson(req)
      const { settings, errors } = validateCircleArcSettingsInput(body)
      if (!settings) return json({ error: errors[0] ?? 'invalid settings', details: errors }, 400)
      if ('enabled' in settings) {
        await setSetting(env, CIRCLE_ARC_SETTING_KEYS.enabled, settings.enabled ? '1' : '0')
      }
      if ('address' in settings) {
        const address = settings.address
        if (address === null) await deleteSetting(env, CIRCLE_ARC_SETTING_KEYS.address)
        else if (address !== undefined) await setSetting(env, CIRCLE_ARC_SETTING_KEYS.address, address)
      }
      await bumpSync(env)
      const saved = await getCircleArcSettings(env)
      await audit(env, authed, 'circle_arc.set', `ARC token gate saved — ARC ${saved.enabled ? 'ON' : 'OFF'}, address ${saved.address ? 'set' : 'not set'}`)
      return json({ ok: true, ...saved })
    }

    // ---- Circle USYC yield gate (Item 5) ----
    // GET/POST /api/admin/circle-usyc-yield (admin session required).
    // The one switch lives in admin_settings (migration 0016, no new
    // migration) and is served to the wallet in /api/sync as
    // circleUsycYieldEnabled. POST accepts a partial update — only the
    // keys present are changed. Every save bumps the sync version, so
    // the wallet picks it up within ~45s. Switching it on reveals the
    // USYC yield section in the Circle wallet; the section itself
    // reports USYC as unavailable — there is no yield figure and no
    // subscribe / redeem flow behind it (USYC is institutional-only
    // and no Entitlements read method could be verified — see
    // src/lib/circleTokens.ts). The switch must never be presented as
    // enabling yield.
    if (path === '/api/admin/circle-usyc-yield' && req.method === 'GET') {
      return json({ ok: true, ...(await getCircleUsycYieldSettings(env)) })
    }
    if (path === '/api/admin/circle-usyc-yield' && req.method === 'POST') {
      const body = await readJson(req)
      const { settings, errors } = validateCircleUsycYieldSettingsInput(body)
      if (!settings) return json({ error: errors[0] ?? 'invalid settings', details: errors }, 400)
      if ('enabled' in settings) {
        await setSetting(env, CIRCLE_USYC_YIELD_SETTING_KEYS.enabled, settings.enabled ? '1' : '0')
      }
      await bumpSync(env)
      const saved = await getCircleUsycYieldSettings(env)
      await audit(env, authed, 'circle_usyc_yield.set', `USYC yield gate saved — yield section ${saved.enabled ? 'ON' : 'OFF'} (section reports unavailable; no yield or subscribe flow)`)
      return json({ ok: true, ...saved })
    }

    // ---- Circle sign-in methods (Item 3 — social login / email OTP) ----
    // GET/POST /api/admin/circle-auth (admin session required). The
    // five flags live in admin_settings (migration 0016, no new
    // migration) and are served to the wallet in GET /api/circle/config
    // as `authMethods`. POST accepts a partial update — only the keys
    // present are changed. These flags are set BY HAND to mirror
    // exactly what is enabled in Circle Console → Wallets →
    // User-Controlled → Configurator → Authentication Methods: no SDK
    // or Circle API reports them, so they cannot be probed. Switching
    // a method on here without the matching Console enablement (and
    // its native setup — google-services.json, Apple Services ID,
    // Facebook App ID) offers a sign-in that fails at login with
    // Circle error 155720 / 155721, and the wallet then hides it.
    // Every save bumps the sync version, so the wallet picks it up
    // within ~45s. PIN is the default method and stays on unless the
    // admin switches it off.
    if (path === '/api/admin/circle-auth' && req.method === 'GET') {
      return json({ ok: true, ...(await getCircleAuthMethods(env)) })
    }
    if (path === '/api/admin/circle-auth' && req.method === 'POST') {
      const body = await readJson(req)
      const { settings, errors } = validateCircleAuthMethodsInput(body)
      if (!settings) return json({ error: errors[0] ?? 'invalid settings', details: errors }, 400)
      const keys: (keyof CircleAuthMethods)[] = ['pin', 'google', 'apple', 'facebook', 'emailOtp']
      for (const key of keys) {
        if (key in settings) {
          await setSetting(env, CIRCLE_AUTH_METHOD_KEYS[key], settings[key] ? '1' : '0')
        }
      }
      await bumpSync(env)
      const saved = await getCircleAuthMethods(env)
      const on = keys.filter((k) => saved[k])
      await audit(env, authed, 'circle.auth_methods_set', `Circle sign-in methods saved — on: ${on.length > 0 ? on.join(', ') : 'none'}`)
      return json({ ok: true, ...saved })
    }

    // ---- Circle product switches (Task 2 — Circle Products page) ----
    // GET/POST /api/admin/circle-products (admin session required).
    // The four new switches live in admin_settings (see
    // src/lib/circleProducts.ts); usycYield / arc / socialLogin are
    // written through their OWN settings here — this route never
    // writes a second copy of those keys:
    // - usycYield -> circle_usyc_yield_enabled (same switch as the
    //   Circle page's USYC yield gate),
    // - arc -> circle_arc_enabled (same switch as the Circle page's
    //   ARC gate; the address stays on the Circle page),
    // - socialLogin -> circle_auth_google + apple + facebook together
    //   (fine-tuning stays on the Circle page).
    // POST accepts a partial update — only the keys present are
    // changed. Every save bumps the sync version, so the wallet hides
    // / disables the product within ~45s.
    if (path === '/api/admin/circle-products' && req.method === 'GET') {
      return json({ ok: true, ...(await getCircleProducts(env)) })
    }
    if (path === '/api/admin/circle-products' && req.method === 'POST') {
      const body = await readJson(req)
      const { settings, errors } = validateCircleProductsInput(body)
      if (!settings) return json({ error: errors[0] ?? 'invalid settings', details: errors }, 400)
      if ('gateway' in settings) {
        await setSetting(env, CIRCLE_PRODUCT_SETTING_KEYS.gateway, settings.gateway ? '1' : '0')
      }
      if ('bridge' in settings) {
        await setSetting(env, CIRCLE_PRODUCT_SETTING_KEYS.bridge, settings.bridge ? '1' : '0')
      }
      if ('eurc' in settings) {
        await setSetting(env, CIRCLE_PRODUCT_SETTING_KEYS.eurc, settings.eurc ? '1' : '0')
      }
      if ('cirbtc' in settings) {
        await setSetting(env, CIRCLE_PRODUCT_SETTING_KEYS.cirbtc, settings.cirbtc ? '1' : '0')
      }
      if ('usycYield' in settings) {
        await setSetting(env, CIRCLE_USYC_YIELD_SETTING_KEYS.enabled, settings.usycYield ? '1' : '0')
      }
      if ('arc' in settings) {
        await setSetting(env, CIRCLE_ARC_SETTING_KEYS.enabled, settings.arc ? '1' : '0')
      }
      if ('socialLogin' in settings) {
        const on = settings.socialLogin ? '1' : '0'
        await setSetting(env, CIRCLE_AUTH_METHOD_KEYS.google, on)
        await setSetting(env, CIRCLE_AUTH_METHOD_KEYS.apple, on)
        await setSetting(env, CIRCLE_AUTH_METHOD_KEYS.facebook, on)
      }
      await bumpSync(env)
      const saved = await getCircleProducts(env)
      const off = (Object.keys(saved) as (keyof CircleProducts)[]).filter((k) => !saved[k])
      await audit(env, authed, 'circle.products_set', `Circle products saved — off: ${off.length > 0 ? off.join(', ') : 'none'}`)
      return json({ ok: true, ...saved })
    }

    // ---- Circle sign-in credentials (Task 3) ----
    // GET/POST /api/admin/circle-credentials (admin session required).
    // Public identifiers live in admin_settings (see
    // src/lib/circleCredentials.ts); the two secrets live in the
    // api_keys table, AES-GCM encrypted with a key derived from
    // CONFIG_SIGNING_SECRET (the same store as the Circle API key).
    // GET never returns a secret value — only presence. POST accepts
    // a partial update: a public field saves its value (null / ''
    // clears it), a secret field saves a new value only when present
    // and non-empty, and `clear*` deletes the stored secret. Saving
    // a secret without CONFIG_SIGNING_SECRET is refused (503) rather
    // than stored unencrypted. Every save bumps the sync version, so
    // the wallet picks the identifiers up within ~45s.
    if (path === '/api/admin/circle-credentials' && req.method === 'GET') {
      return json({ ok: true, ...(await getCircleCredentials(env)) })
    }
    if (path === '/api/admin/circle-credentials' && req.method === 'POST') {
      const body = await readJson(req)
      const { settings, errors } = validateCircleCredentialsInput(body)
      if (!settings) return json({ error: errors[0] ?? 'invalid settings', details: errors }, 400)
      const needsSecretStore =
        (settings.facebookClientToken !== undefined && settings.facebookClientToken !== '') ||
        (settings.smtpPassword !== undefined && settings.smtpPassword !== '') ||
        settings.clearFacebookClientToken === true ||
        settings.clearSmtpPassword === true
      if (needsSecretStore && !env.CONFIG_SIGNING_SECRET) {
        return json({ error: 'CONFIG_SIGNING_SECRET is not set. Set it with: wrangler pages secret put CONFIG_SIGNING_SECRET --project-name stelix-admin. Secrets are never stored unencrypted, so nothing was saved.' }, 503)
      }
      const pubKeys: (keyof typeof CIRCLE_CREDENTIAL_SETTING_KEYS)[] = [
        'googleWebClientId', 'facebookAppId', 'appleServicesId', 'smtpHost', 'smtpPort', 'smtpUsername',
      ]
      for (const key of pubKeys) {
        if (!(key in settings)) continue
        const value = settings[key]
        if (value === null || value === undefined) await deleteSetting(env, CIRCLE_CREDENTIAL_SETTING_KEYS[key])
        else await setSetting(env, CIRCLE_CREDENTIAL_SETTING_KEYS[key], String(value))
      }
      const saveSecret = async (name: string, value: string) => {
        const key = await deriveApiKeyEncryptionKey(env.CONFIG_SIGNING_SECRET as string)
        const encrypted = await encryptApiKeyValue(key, value)
        const hint = maskApiKeyHint(value)
        await env.DB.prepare(
          `INSERT INTO api_keys (name, hint, value, updated_by, updated_at) VALUES (?, ?, ?, ?, datetime('now'))
           ON CONFLICT(name) DO UPDATE SET hint = excluded.hint, value = excluded.value, updated_by = excluded.updated_by, updated_at = datetime('now')`,
        ).bind(name, hint, encrypted, authed).run()
      }
      if (settings.facebookClientToken) {
        await saveSecret(CIRCLE_CRED_FACEBOOK_CLIENT_TOKEN_KEY, settings.facebookClientToken)
      }
      if (settings.clearFacebookClientToken === true) {
        await env.DB.prepare('DELETE FROM api_keys WHERE name = ?').bind(CIRCLE_CRED_FACEBOOK_CLIENT_TOKEN_KEY).run()
      }
      if (settings.smtpPassword) {
        await saveSecret(CIRCLE_CRED_SMTP_PASSWORD_KEY, settings.smtpPassword)
      }
      if (settings.clearSmtpPassword === true) {
        await env.DB.prepare('DELETE FROM api_keys WHERE name = ?').bind(CIRCLE_CRED_SMTP_PASSWORD_KEY).run()
      }
      await bumpSync(env)
      const saved = await getCircleCredentials(env)
      await audit(env, authed, 'circle.credentials_set', 'Circle sign-in credentials saved (public identifiers in admin_settings; secrets encrypted at rest, values never logged or returned)')
      return json({ ok: true, ...saved })
    }

    // ---- App Config and Releases (HMAC-signed) ----
    if (path === '/api/admin/config' && req.method === 'GET') {
      const row = await env.DB.prepare('SELECT * FROM config_versions ORDER BY id DESC LIMIT 1').first<{
        version: string
        payload_json: string
        signature: string | null
        published_by: string
        created_at: string
      }>()
      if (!row) return json({ config: null, note: 'No signed config published yet.' })
      let payload: unknown = null
      try { payload = JSON.parse(row.payload_json) } catch { payload = null }
      return json({ config: { version: row.version, payload, signature: row.signature, publishedBy: row.published_by, publishedAt: row.created_at } })
    }
    if (path === '/api/admin/config' && req.method === 'POST') {
      if (!env.CONFIG_SIGNING_SECRET) {
        return json({ error: 'CONFIG_SIGNING_SECRET is not set. Set it with: wrangler pages secret put CONFIG_SIGNING_SECRET --project-name stelix-admin. Config is never published unsigned.' }, 503)
      }
      const body = await readJson(req)
      const minAppVersion = String(body.minAppVersion ?? '').trim()
      const forceUpgrade = body.forceUpgrade === true
      const flags = (body.flags ?? {}) as Record<string, unknown>
      if (!/^\d+\.\d+\.\d+$/.test(minAppVersion)) return json({ error: 'minAppVersion must look like 2.0.0' }, 400)
      const feeRow = await env.DB.prepare('SELECT version FROM fee_versions ORDER BY version DESC LIMIT 1').first<{ version: number }>()
      const chains = await getChains(env)
      const payload = {
        minAppVersion,
        forceUpgrade,
        flags: {
          bullLockAutoSell: flags.bullLockAutoSell !== false,
          trailingStop: flags.trailingStop !== false,
          yieldWhileLocked: flags.yieldWhileLocked === true,
          groupLocks: flags.groupLocks === true,
        },
        feeVersion: feeRow?.version ?? null,
        chains: chains.map((c) => ({
          id: c.id, name: c.name, chainId: c.chain_id, status: c.status, isDefault: c.is_default === 1,
          vaultAddress: c.vault_address, stablecoin: c.stablecoin, stablecoinAddress: c.stablecoin_address,
          dexRouter: c.dex_router, explorerUrl: c.explorer_url,
          active: (c.active ?? 1) === 1, isTestnet: (c.is_testnet ?? (c.status === 'testnet' ? 1 : 0)) === 1,
          nativeToken: c.native_token, nativeDecimals: c.native_decimals ?? 18,
          stablecoinDecimals: c.stablecoin_decimals ?? 6, gasToken: c.gas_token ?? c.native_token,
          rpcUrls: c.rpc_urls ? c.rpc_urls.split(',').map((s) => s.trim()).filter(Boolean) : [],
          pairedChainId: c.paired_chain_id ?? null,
          comingSoon: (c.coming_soon ?? 0) === 1,
        })),
        publishedAt: new Date().toISOString(),
      }
      const payloadJson = JSON.stringify(payload)
      const signature = b64url(await hmac(env.CONFIG_SIGNING_SECRET, payloadJson))
      const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM config_versions').first<{ n: number }>()
      const version = `v${(count?.n ?? 0) + 1}`
      await env.DB.prepare('INSERT INTO config_versions (version, payload_json, signature, published_by) VALUES (?, ?, ?, ?)').bind(version, payloadJson, signature, authed).run()
      await bumpSync(env)
      await audit(env, authed, 'config.publish', `signed config ${version} published (min app ${minAppVersion})`)
      return json({ ok: true, version, payload, signature }, 201)
    }

    // ---- Locks (read-only; written by the keeper indexer) ----
    if (path === '/api/admin/locks' && req.method === 'GET') {
      const owner = url.searchParams.get('owner')
      const chainFilter = url.searchParams.get('chain')
      let sql = 'SELECT * FROM locks'
      const clauses: string[] = []
      const values: unknown[] = []
      if (owner) { clauses.push('owner = ?'); values.push(owner) }
      if (chainFilter) { clauses.push('chain_id = ?'); values.push(chainFilter) }
      if (clauses.length > 0) sql += ' WHERE ' + clauses.join(' AND ')
      sql += ' ORDER BY created_at DESC, id DESC LIMIT 100'
      const { results } = await env.DB.prepare(sql).bind(...values).all()
      return json({ locks: results ?? [] })
    }

    // ---- Launchpad Manager (free launches: gas only, no Stelix fee) ----
    // Launches are recorded here only after they exist on-chain
    // (StelixLaunchpad.createLaunch on Arc testnet). approval_status is the
    // admin's listing decision; the public feed lists approved launches only.
    // Liquidity: liquidity_manager stays null until a liquidity-manager
    // contract is set on-chain (pending Arc DEX confirmation) — the admin
    // must never present a launch as "liquidity locked on a DEX" before then.
    const launchIdMatch = /^\/api\/admin\/launches\/(\d+)(\/contributions)?$/.exec(path)
    const isDigits = (v: unknown): v is string => typeof v === 'string' && /^\d+$/.test(v)
    if (path === '/api/admin/launches' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM launches ORDER BY created_at DESC, id DESC LIMIT 100').all()
      // Launchpad + factory addresses per chain (the Launchpad page shows
      // one Contracts card per chain). The arc fields stay for backward
      // compatibility with older admin builds.
      const { results: chainRows } = await env.DB.prepare('SELECT id, launchpad_address, token_factory_address FROM chains').all<{ id: string; launchpad_address: string | null; token_factory_address: string | null }>()
      const chainContracts = (chainRows ?? []).map((c) => ({ id: c.id, launchpadAddress: c.launchpad_address ?? null, factoryAddress: c.token_factory_address ?? null }))
      const arcContracts = chainContracts.find((c) => c.id === 'arc')
      return json({
        launches: results ?? [],
        chains: chainContracts,
        launchpadAddress: arcContracts?.launchpadAddress ?? null,
        factoryAddress: arcContracts?.factoryAddress ?? null,
        liquidityManager: null,
        note: 'Launchpad contracts are registered per chain. Liquidity lock is pending Arc DEX confirmation until a liquidity manager is set.',
      })
    }
    if (path === '/api/admin/launches' && req.method === 'POST') {
      const body = await readJson(req)
      const chainId = String(body.chainId ?? body.chain_id ?? 'arc')
      const seller = String(body.seller ?? '').trim()
      const tokenAddress = String(body.tokenAddress ?? body.token_address ?? '').trim()
      const tokenSymbol = String(body.tokenSymbol ?? body.token_symbol ?? '').trim().toUpperCase()
      const tokenName = String(body.tokenName ?? body.token_name ?? '').trim()
      const tokenDecimals = Number(body.tokenDecimals ?? body.token_decimals ?? 18)
      const logoUrl = body.logoUrl ? String(body.logoUrl) : null
      const pricePerToken = String(body.pricePerToken ?? body.price_per_token ?? '')
      const softCap = String(body.softCap ?? body.soft_cap ?? '')
      const hardCap = String(body.hardCap ?? body.hard_cap ?? '')
      const tokensForSale = String(body.tokensForSale ?? body.tokens_for_sale ?? '')
      const startTime = Number(body.startTime ?? body.start_time ?? NaN)
      const endTime = Number(body.endTime ?? body.end_time ?? NaN)
      const liquidityLockBps = Number(body.liquidityLockBps ?? body.liquidity_lock_bps ?? 0)
      const saleId = body.saleId === undefined || body.saleId === null ? null : Number(body.saleId)
      const txHash = body.txHash ? String(body.txHash) : null
      if (!isAddress(seller)) return json({ error: 'seller must be a valid 0x address' }, 400)
      if (!isAddress(tokenAddress)) return json({ error: 'tokenAddress must be a valid 0x address' }, 400)
      if (!tokenSymbol) return json({ error: 'tokenSymbol is required' }, 400)
      if (!Number.isInteger(tokenDecimals) || tokenDecimals < 0 || tokenDecimals > 18) return json({ error: 'tokenDecimals must be 0–18' }, 400)
      if (logoUrl && !/^https?:\/\//.test(logoUrl)) return json({ error: 'logoUrl must be an http(s) URL' }, 400)
      if (!isDigits(pricePerToken) || BigInt(pricePerToken) <= 0n) return json({ error: 'pricePerToken must be micro-USDC per whole token, greater than 0' }, 400)
      if (!isDigits(softCap) || BigInt(softCap) <= 0n) return json({ error: 'softCap must be micro-USDC, greater than 0' }, 400)
      if (!isDigits(hardCap) || BigInt(hardCap) < BigInt(softCap)) return json({ error: 'hardCap must be micro-USDC, at least the soft cap' }, 400)
      if (!isDigits(tokensForSale) || BigInt(tokensForSale) <= 0n) return json({ error: 'tokensForSale must be token smallest units, greater than 0' }, 400)
      if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || startTime >= endTime) return json({ error: 'startTime must be before endTime (epoch seconds)' }, 400)
      if (!Number.isInteger(liquidityLockBps) || liquidityLockBps < 0 || liquidityLockBps > 5000) return json({ error: 'liquidityLockBps must be 0–5000 (max 50%)' }, 400)
      if (saleId !== null && (!Number.isInteger(saleId) || saleId < 0)) return json({ error: 'saleId must be a non-negative integer' }, 400)
      const chain = await env.DB.prepare('SELECT * FROM chains WHERE id = ?').bind(chainId).first()
      if (!chain) return json({ error: 'chain not found in Chain Manager' }, 400)
      const run = await env.DB.prepare(
        'INSERT INTO launches (sale_id, chain_id, seller, token_address, token_symbol, token_name, token_decimals, logo_url, price_per_token, soft_cap, hard_cap, raised, tokens_sold, contributors, start_time, end_time, liquidity_lock_bps, tokens_for_sale, status, finalized, approval_status, liquidity_manager, liquidity_released, tx_hash, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(
        saleId, chainId, seller, tokenAddress, tokenSymbol, tokenName, tokenDecimals, logoUrl,
        pricePerToken, softCap, hardCap, '0', '0', 0, startTime, endTime, liquidityLockBps,
        tokensForSale, 'Active', 0, 'pending', null, 0, txHash, authed,
      ).run()
      const id = (run as unknown as { meta?: { last_row_id?: number } }).meta?.last_row_id ?? null
      // A launch registered by the admin is a verified Stelix token: put it
      // in the Token/DEX registry (verified=1) with its logo, so the wallet
      // shows the logo wherever the contract address is imported. An
      // existing registry row keeps its logo when this launch has none.
      await env.DB.prepare(
        `INSERT INTO tokens (symbol, chain_id, address, decimals, verified, featured, logo_url)
         VALUES (?, ?, ?, ?, 1, 0, ?)
         ON CONFLICT(chain_id, address) DO UPDATE SET
           symbol = excluded.symbol, decimals = excluded.decimals, verified = 1,
           logo_url = COALESCE(excluded.logo_url, tokens.logo_url)`,
      ).bind(tokenSymbol, chainId, tokenAddress, tokenDecimals, logoUrl).run()
      await bumpSync(env)
      await audit(env, authed, 'launchpad.register', `Launch recorded: ${tokenSymbol} on ${chainId} (sale ${saleId ?? 'unconfirmed'}), pending approval; token registered with logo`)
      return json({ ok: true, id }, 201)
    }

    // Logo upload for the Launchpad (admin only). The file — never a link —
    // is stored in D1 (R2 is not enabled on this account) and served at
    // GET /api/logo/:key. The returned URL is what the admin stores as the
    // launch logo and what goes on-chain as the token's logoURI, so the
    // logo shows wherever the contract address is imported.
    // Limits: 256 KB max, PNG/JPEG/WebP/GIF only (no SVG — it can carry
    // scripts). Keys are random and never overwritten.
    if (path === '/api/admin/launches/logo' && req.method === 'POST') {
      const form = await req.formData().catch(() => null)
      const file = form?.get('file')
      if (!(file instanceof File)) return json({ error: 'attach a logo image file (PNG, JPG, WebP or GIF, max 256 KB)' }, 400)
      const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
      if (!allowed.includes(file.type)) return json({ error: `logo must be PNG, JPG, WebP or GIF — "${file.type || 'unknown type'}" is not accepted` }, 400)
      if (file.size <= 0 || file.size > 256 * 1024) return json({ error: 'logo must be between 1 byte and 256 KB' }, 400)
      const bytes = new Uint8Array(await file.arrayBuffer())
      let bin = ''
      const CHUNK = 8192
      for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
      const key = `l${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('')}`
      await env.DB.prepare('INSERT INTO launch_logos (key, content_type, data, created_by) VALUES (?, ?, ?, ?)').bind(key, file.type, btoa(bin), authed).run()
      const url = `${new URL(req.url).origin}/api/logo/${key}`
      await audit(env, authed, 'launchpad.logo_upload', `logo uploaded (${file.type}, ${file.size} bytes) -> ${key}`)
      return json({ ok: true, key, url }, 201)
    }
    if (launchIdMatch && req.method === 'PATCH' && !launchIdMatch[2]) {
      const body = await readJson(req)
      const id = Number(launchIdMatch[1])
      const row = await env.DB.prepare('SELECT * FROM launches WHERE id = ?').bind(id).first()
      if (!row) return json({ error: 'launch not found' }, 404)
      const sets: string[] = []
      const values: unknown[] = []
      const set = (col: string, v: unknown) => { sets.push(`${col} = ?`); values.push(v) }
      // ---- BEGIN: Launch terms edit (Launchpad page Edit button) ----
      // Edits the sale terms of a launch: price, caps, tokens for sale,
      // sale window, liquidity lock. A second worker (tokens page) will
      // append its own endpoint after this block — keep additions inside
      // clearly delimited blocks and reuse the shared `set()` + audit
      // below, so no other code in this handler needs to change.
      //
      // GUARDRAIL (server-side, the UI only mirrors it): while the launch
      // has no money in (raised == 0, contributors == 0, and no rows in
      // launch_contributions) every term is freely editable. Once money is
      // in, the price, caps and tokens for sale are BLOCKED — contributors
      // bought in on those terms, and changing them would change what
      // they are owed. The sale window and liquidity lock may still move,
      // but only with an explicit confirmTermsChange: true, so the admin
      // has to acknowledge the change. All money values are plain digit
      // strings (micro-USDC / token smallest units) validated with
      // BigInt — scientific notation such as "1e+23" is rejected.
      let termsUpdated = false
      const pickTerm = (camel: string, snake: string): unknown => body[camel] ?? body[snake]
      const termPrice = pickTerm('pricePerToken', 'price_per_token')
      const termSoft = pickTerm('softCap', 'soft_cap')
      const termHard = pickTerm('hardCap', 'hard_cap')
      const termTokens = pickTerm('tokensForSale', 'tokens_for_sale')
      const termStart = pickTerm('startTime', 'start_time')
      const termEnd = pickTerm('endTime', 'end_time')
      const termLock = pickTerm('liquidityLockBps', 'liquidity_lock_bps')
      const hasTerms = [termPrice, termSoft, termHard, termTokens, termStart, termEnd, termLock].some((v) => v !== undefined)
      if (hasTerms) {
        // Digits-only check first: this is what rejects "1e+23".
        const badDigits = (v: unknown, label: string): string | null =>
          isDigits(String(v ?? '')) ? null : `${label} must be plain digits — scientific notation such as "1e+23" is not accepted`
        let termsError: string | null = null
        if (termPrice !== undefined) termsError ??= badDigits(termPrice, 'pricePerToken')
        if (termSoft !== undefined) termsError ??= badDigits(termSoft, 'softCap')
        if (termHard !== undefined) termsError ??= badDigits(termHard, 'hardCap')
        if (termTokens !== undefined) termsError ??= badDigits(termTokens, 'tokensForSale')
        if (termsError) return json({ error: termsError }, 400)
        // Merged values: a field not sent keeps the stored value, so a
        // partial edit is validated against the launch as it will stand.
        const price = termPrice !== undefined ? String(termPrice) : String(row.price_per_token)
        const soft = termSoft !== undefined ? String(termSoft) : String(row.soft_cap)
        const hard = termHard !== undefined ? String(termHard) : String(row.hard_cap)
        const tokens = termTokens !== undefined ? String(termTokens) : String(row.tokens_for_sale)
        const start = termStart !== undefined ? Number(termStart) : Number(row.start_time)
        const end = termEnd !== undefined ? Number(termEnd) : Number(row.end_time)
        const lockBps = termLock !== undefined ? Number(termLock) : Number(row.liquidity_lock_bps)
        if (BigInt(price) <= 0n) return json({ error: 'pricePerToken must be micro-USDC per whole token, greater than 0' }, 400)
        if (BigInt(soft) <= 0n) return json({ error: 'softCap must be micro-USDC, greater than 0' }, 400)
        if (BigInt(hard) < BigInt(soft)) return json({ error: 'hardCap must be micro-USDC, at least the soft cap' }, 400)
        if (BigInt(tokens) <= 0n) return json({ error: 'tokensForSale must be token smallest units, greater than 0' }, 400)
        if (!tokensCoverHardCap(tokens, hard, price, Number(row.token_decimals))) {
          const needed = requiredTokensForSale(hard, price, Number(row.token_decimals))
          return json({ error: `tokensForSale does not cover the hard cap at this price — at least ${needed ?? '?'} smallest units (${smallestToWhole(needed ?? '0', Number(row.token_decimals))} whole tokens) are needed to reach the hard cap` }, 400)
        }
        if (!Number.isInteger(start) || !Number.isInteger(end) || start >= end) return json({ error: 'startTime must be before endTime (epoch seconds)' }, 400)
        if (!Number.isInteger(lockBps) || lockBps < 0 || lockBps > 5000) return json({ error: 'liquidityLockBps must be 0–5000 (max 50%)' }, 400)
        // Money-in guardrail: raised / contributors on the row, plus a
        // contributions-table count (the row counters are only synced by
        // admin updates, so a recorded contribution alone must block too).
        const raisedBig = /^\d+$/.test(String(row.raised ?? '')) ? BigInt(String(row.raised)) : 0n
        const backers = Number(row.contributors ?? 0)
        let contribCount = 0
        if (raisedBig === 0n && backers === 0) {
          const counted = await env.DB.prepare('SELECT COUNT(*) AS n FROM launch_contributions WHERE launch_id = ?').bind(id).first<{ n: number }>()
          contribCount = Number(counted?.n ?? 0)
        }
        const moneyIn = raisedBig > 0n || backers > 0 || contribCount > 0
        const priceLikeChanged = price !== String(row.price_per_token) || soft !== String(row.soft_cap) || hard !== String(row.hard_cap) || tokens !== String(row.tokens_for_sale)
        if (moneyIn && priceLikeChanged) {
          return json({ error: 'This launch already has contributions — sale price, soft cap, hard cap and tokens for sale can no longer be changed, because contributors bought in on those terms' }, 400)
        }
        const scheduleChanged = start !== Number(row.start_time) || end !== Number(row.end_time) || lockBps !== Number(row.liquidity_lock_bps)
        if (moneyIn && scheduleChanged && body.confirmTermsChange !== true && body.confirm_terms_change !== true) {
          return json({ error: 'This launch already has contributions — changing the sale dates or liquidity lock needs an explicit confirmation (confirmTermsChange: true) because it changes what contributors were promised' }, 400)
        }
        if (termPrice !== undefined) set('price_per_token', price)
        if (termSoft !== undefined) set('soft_cap', soft)
        if (termHard !== undefined) set('hard_cap', hard)
        if (termTokens !== undefined) set('tokens_for_sale', tokens)
        if (termStart !== undefined) set('start_time', start)
        if (termEnd !== undefined) set('end_time', end)
        if (termLock !== undefined) set('liquidity_lock_bps', lockBps)
        termsUpdated = true
      }
      // ---- END: Launch terms edit ----
      if (body.approvalStatus !== undefined || body.approval_status !== undefined) {
        const approval = String(body.approvalStatus ?? body.approval_status)
        if (!['pending', 'approved', 'rejected'].includes(approval)) return json({ error: 'approvalStatus must be pending, approved or rejected' }, 400)
        set('approval_status', approval)
      }
      if (body.status !== undefined) {
        if (!['Active', 'Success', 'Failed'].includes(String(body.status))) return json({ error: 'status must be Active, Success or Failed' }, 400)
        set('status', String(body.status))
      }
      if (body.raised !== undefined) {
        if (!isDigits(String(body.raised))) return json({ error: 'raised must be micro-USDC digits' }, 400)
        set('raised', String(body.raised))
      }
      if (body.tokensSold !== undefined) {
        if (!isDigits(String(body.tokensSold))) return json({ error: 'tokensSold must be token smallest units' }, 400)
        set('tokens_sold', String(body.tokensSold))
      }
      if (body.contributors !== undefined) {
        if (!Number.isInteger(Number(body.contributors)) || Number(body.contributors) < 0) return json({ error: 'contributors must be a non-negative integer' }, 400)
        set('contributors', Number(body.contributors))
      }
      if (body.finalized !== undefined) set('finalized', body.finalized === true || body.finalized === 1 ? 1 : 0)
      if (body.liquidityReleased !== undefined) set('liquidity_released', body.liquidityReleased === true || body.liquidityReleased === 1 ? 1 : 0)
      if (body.liquidityManager !== undefined) {
        const m = body.liquidityManager === null ? null : String(body.liquidityManager)
        if (m !== null && !isAddress(m)) return json({ error: 'liquidityManager must be a valid 0x address or null' }, 400)
        set('liquidity_manager', m)
      }
      if (body.saleId !== undefined) {
        if (body.saleId !== null && (!Number.isInteger(Number(body.saleId)) || Number(body.saleId) < 0)) return json({ error: 'saleId must be a non-negative integer' }, 400)
        set('sale_id', body.saleId === null ? null : Number(body.saleId))
      }
      if (body.txHash !== undefined) set('tx_hash', body.txHash === null ? null : String(body.txHash))
      if (sets.length === 0) return json({ error: 'nothing to update' }, 400)
      await env.DB.prepare(`UPDATE launches SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id = ?`).bind(...values, id).run()
      // Terms edits change what the app shows, so bump the sync version.
      if (termsUpdated) await bumpSync(env)
      await audit(env, authed, 'launchpad.update', `Launch id ${id} updated (${sets.map((s) => s.split(' ')[0]).join(', ')})`)
      return json({ ok: true, id })
    }
    if (launchIdMatch && launchIdMatch[2] && req.method === 'GET') {
      const id = Number(launchIdMatch[1])
      const { results } = await env.DB.prepare('SELECT * FROM launch_contributions WHERE launch_id = ? ORDER BY created_at DESC, id DESC LIMIT 100').bind(id).all()
      return json({ contributions: results ?? [] })
    }
    if (launchIdMatch && launchIdMatch[2] && req.method === 'POST') {
      const id = Number(launchIdMatch[1])
      const row = await env.DB.prepare('SELECT * FROM launches WHERE id = ?').bind(id).first()
      if (!row) return json({ error: 'launch not found' }, 404)
      const body = await readJson(req)
      const contributor = String(body.contributor ?? '').trim()
      const amount = String(body.amount ?? '')
      const txHash = body.txHash ? String(body.txHash) : null
      if (!isAddress(contributor)) return json({ error: 'contributor must be a valid 0x address' }, 400)
      if (!isDigits(amount) || BigInt(amount) <= 0n) return json({ error: 'amount must be micro-USDC, greater than 0' }, 400)
      const run = await env.DB.prepare(
        'INSERT INTO launch_contributions (launch_id, contributor, amount, tx_hash) VALUES (?, ?, ?, ?)',
      ).bind(id, contributor, amount, txHash).run()
      const cid = (run as unknown as { meta?: { last_row_id?: number } }).meta?.last_row_id ?? null
      await audit(env, authed, 'launchpad.contribution', `Contribution ${amount} micro-USDC recorded for launch id ${id}`)
      return json({ ok: true, id: cid }, 201)
    }

    // ---- Support Lookup (public on-chain state only; never seed phrases) ----
    if (path === '/api/support' && req.method === 'GET') {
      const q = (url.searchParams.get('q') ?? '').trim()
      if (!q) return json({ error: 'q (wallet, lock ID or tx hash) required' }, 400)
      if (q.split(/\s+/).length >= 11 || /seed phrase|mnemonic|private key/i.test(q)) {
        return json({ error: 'Never enter a seed phrase, mnemonic or private key here. Support can only look up public on-chain state.' }, 400)
      }
      const chains = await getChains(env)
      // Transaction hash (regex test, not the isTxHash type guard: q is
      // already a string, so the guard would narrow it to never below).
      if (/^0x[0-9a-fA-F]{64}$/.test(q)) {
        for (const chain of chains) {
          const rpcUrl = (chain.rpc_urls.split(',')[0] ?? '').trim()
          if (!rpcUrl) continue
          try {
            const [tx, receipt] = await Promise.all([
              rpcCall(rpcUrl, 'eth_getTransactionByHash', [q]),
              rpcCall(rpcUrl, 'eth_getTransactionReceipt', [q]),
            ])
            if (tx) {
              const t = tx as { from?: string; to?: string | null; value?: string; blockNumber?: string }
              const r = receipt as { status?: string; blockNumber?: string; gasUsed?: string } | null
              return json({
                found: true, type: 'transaction', chain: chain.name, chainId: chain.id,
                result: {
                  hash: q, from: t.from ?? null, to: t.to ?? null,
                  valueWei: t.value ? hexToBigInt(t.value).toString() : null,
                  blockNumber: r?.blockNumber ? Number(hexToBigInt(r.blockNumber)) : t.blockNumber ? Number(hexToBigInt(t.blockNumber)) : null,
                  status: r ? (r.status === '0x1' ? 'success' : 'failed') : 'pending',
                  explorerUrl: `${chain.explorer_url.replace(/\/$/, '')}/tx/${q}`,
                },
              })
            }
          } catch {
            // Try the next chain.
          }
        }
        return json({ found: false, type: 'transaction', query: q, note: 'No transaction with this hash was found on any configured chain.' })
      }
      // Wallet address (regex test, not the isAddress type guard, for the
      // same narrowing reason as above).
      if (/^0x[0-9a-fA-F]{40}$/.test(q)) {
        const { results: d1Locks } = await env.DB.prepare('SELECT * FROM locks WHERE owner = ? ORDER BY created_at DESC LIMIT 50').bind(q.toLowerCase()).all()
        const onChainLocks: { chain: string; lockId: string; owner: string; token: string; amountRemaining: string; status: string; unlockTime: string }[] = []
        const balances: { chain: string; balanceRaw: string }[] = []
        for (const chain of chains) {
          const rpcUrl = (chain.rpc_urls.split(',')[0] ?? '').trim()
          if (!rpcUrl) continue
          try {
            const bal = await rpcCall(rpcUrl, 'eth_getBalance', [q, 'latest'])
            if (typeof bal === 'string') balances.push({ chain: chain.name, balanceRaw: hexToBigInt(bal).toString() })
          } catch { /* balance unavailable for this chain */ }
          if (!chain.vault_address) continue
          try {
            const raw = await ethCall(rpcUrl, chain.vault_address, '0x23a35de9' + pad32(q))
            for (const id of decodeUintArray(raw)) {
              try {
                const lockRaw = await ethCall(rpcUrl, chain.vault_address, '0xd68f4dd1' + '0'.repeat(64 - id.toString(16).length) + id.toString(16))
                const decoded = decodeGetLock(lockRaw)
                if (decoded) {
                  onChainLocks.push({
                    chain: chain.name, lockId: id.toString(), owner: decoded.owner, token: decoded.token,
                    amountRemaining: decoded.amountRemaining, status: decoded.status,
                    unlockTime: new Date(decoded.unlockTime * 1000).toISOString(),
                  })
                }
              } catch { /* lock read failed; skip */ }
            }
          } catch { /* vault read failed; skip */ }
        }
        return json({
          found: (d1Locks?.length ?? 0) > 0 || onChainLocks.length > 0 || balances.length > 0,
          type: 'wallet', query: q,
          result: { d1Locks: d1Locks ?? [], onChainLocks, balances },
        })
      }
      // Lock ID: numeric (on-chain lock id) or LK-… (D1 id)
      const numericId = /^\d+$/.test(q) ? BigInt(q) : null
      const { results: d1ById } = await env.DB.prepare('SELECT * FROM locks WHERE id = ? LIMIT 1').bind(q).all()
      if (d1ById && d1ById.length > 0) {
        return json({ found: true, type: 'lock', query: q, result: { source: 'D1', lock: d1ById[0] } })
      }
      if (numericId !== null) {
        for (const chain of chains) {
          if (!chain.vault_address) continue
          const rpcUrl = (chain.rpc_urls.split(',')[0] ?? '').trim()
          if (!rpcUrl) continue
          try {
            const lockRaw = await ethCall(rpcUrl, chain.vault_address, '0xd68f4dd1' + '0'.repeat(64 - numericId.toString(16).length) + numericId.toString(16))
            const decoded = decodeGetLock(lockRaw)
            if (decoded && decoded.owner !== '0x0000000000000000000000000000000000000000') {
              return json({
                found: true, type: 'lock', query: q,
                result: {
                  source: 'on-chain', chain: chain.name, chainId: chain.id, vault: chain.vault_address,
                  lockId: q, owner: decoded.owner, token: decoded.token, amountRemaining: decoded.amountRemaining,
                  amountTotal: decoded.amountTotal, entryPriceUsd: decoded.entryPrice,
                  unlockTime: new Date(decoded.unlockTime * 1000).toISOString(), stablecoin: decoded.stablecoin,
                  status: decoded.status, explorerUrl: `${chain.explorer_url.replace(/\/$/, '')}/address/${chain.vault_address}`,
                },
              })
            }
          } catch { /* not on this chain */ }
        }
      }
      return json({ found: false, type: 'lock', query: q, note: 'No lock with this ID was found in D1 or on any deployed vault.' })
    }

    // ---- Keeper ----
    if (path === '/api/keeper/runs' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM keeper_runs ORDER BY started_at DESC LIMIT 50').all()
      return json({ runs: results ?? [] })
    }
    if (path === '/api/admin/keeper/status' && req.method === 'GET') {
      const state = await env.DB.prepare('SELECT * FROM keeper_state WHERE id = 1').first<{
        paused: number
        keeper_address: string | null
        updated_at: string
      }>()
      const lastRun = await env.DB.prepare('SELECT * FROM keeper_runs ORDER BY started_at DESC LIMIT 1').first<{
        started_at: string
        status: string
        failed: number
      }>()
      const failed24h = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM keeper_runs WHERE status = 'failed' AND datetime(started_at) > datetime('now', '-24 hours')",
      ).first<{ n: number }>()
      const balances: { chain: string; balanceRaw: string; balance: string }[] = []
      if (state?.keeper_address) {
        for (const chain of await getChains(env)) {
          const rpcUrl = (chain.rpc_urls.split(',')[0] ?? '').trim()
          if (!rpcUrl) continue
          try {
            const bal = await rpcCall(rpcUrl, 'eth_getBalance', [state.keeper_address, 'latest'])
            if (typeof bal === 'string') {
              const raw = hexToBigInt(bal)
              const decimals = chain.id === 'arc' ? 6 : 18
              balances.push({ chain: chain.name, balanceRaw: raw.toString(), balance: (Number(raw) / 10 ** decimals).toString() })
            }
          } catch { /* skip */ }
        }
      }
      return json({
        paused: (state?.paused ?? 0) === 1,
        keeperAddress: state?.keeper_address ?? null,
        updatedAt: state?.updated_at ?? null,
        keeperLive: Boolean(env.KEEPER_WORKER_URL),
        keeperWorkerUrl: env.KEEPER_WORKER_URL ? 'configured' : null,
        lastRun: lastRun ?? null,
        failedRuns24h: failed24h?.n ?? 0,
        balances,
      })
    }
    if (path === '/api/admin/keeper/pause' && req.method === 'POST') {
      const body = await readJson(req)
      const paused = body.paused === true ? 1 : 0
      const keeperAddress = body.keeperAddress ? String(body.keeperAddress) : null
      if (keeperAddress !== null && !isAddress(keeperAddress)) return json({ error: 'keeperAddress must be a valid 0x address' }, 400)
      await env.DB.prepare(
        "INSERT INTO keeper_state (id, paused, keeper_address, updated_by, updated_at) VALUES (1, ?, ?, ?, datetime('now')) ON CONFLICT(id) DO UPDATE SET paused = excluded.paused, keeper_address = COALESCE(excluded.keeper_address, keeper_address), updated_by = excluded.updated_by, updated_at = excluded.updated_at",
      ).bind(paused, keeperAddress, authed).run()
      await audit(env, authed, paused ? 'keeper.pause' : 'keeper.resume', paused ? 'Keeper paused by admin' : 'Keeper resumed by admin')
      return json({ ok: true, paused: paused === 1 })
    }
    if (path === '/api/admin/keeper/run-now' && req.method === 'POST') {
      const state = await env.DB.prepare('SELECT paused FROM keeper_state WHERE id = 1').first<{ paused: number }>()
      if ((state?.paused ?? 0) === 1) return json({ error: 'Keeper is paused. Resume it before running now.', live: false }, 409)
      if (!env.KEEPER_WORKER_URL) {
        return json({ ok: false, live: false, message: 'Keeper worker is not live yet — no KEEPER_WORKER_URL is configured. No run was started and nothing was recorded.' }, 503)
      }
      if (!env.KEEPER_RUN_KEY) {
        return json({ ok: false, live: false, message: 'Keeper worker URL is set but KEEPER_RUN_KEY is not configured. Set the secret before Run Now can trigger the keeper.' }, 503)
      }
      try {
        const r = await fetchWithTimeout(`${env.KEEPER_WORKER_URL.replace(/\/$/, '')}/run`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-stelix-keeper-key': env.KEEPER_RUN_KEY },
          body: JSON.stringify({ trigger: 'admin-run-now', by: authed }),
        }, 30000)
        const body = (await r.json().catch(() => ({}))) as Record<string, unknown>
        if (!r.ok) return json({ ok: false, live: true, message: `Keeper worker returned HTTP ${r.status}.`, detail: body }, 502)
        await audit(env, authed, 'keeper.run_now', 'Manual keeper run triggered from admin')
        return json({ ok: true, live: true, keeper: body })
      } catch {
        return json({ ok: false, live: true, message: 'Keeper worker did not respond. No run was recorded.' }, 502)
      }
    }

    // ---- Contract Studio: compile / deploy / verify / register ----
    if (path === '/api/admin/compile' && req.method === 'POST') {
      const body = await readJson(req)
      const source = String(body.source ?? '')
      if (!source || !source.includes('contract StelixVault')) {
        return json({ error: 'source must contain the StelixVault contract' }, 400)
      }
      const sourceHash = await sha256Hex(source)
      const matchesArtifact = sourceHash === ARTIFACT_SOURCE_HASH
      const warnings: string[] = []
      if (!matchesArtifact) {
        warnings.push('Source differs from the compiled artifact (solc 0.8.24, scripts/compile.mjs). Run `npm run compile:contract` in apps/admin to rebuild the artifact before deploying.')
      }
      const job = {
        sourceHash,
        compiler: `solc ${SOLC_PINNED}`,
        bytecodeHash: matchesArtifact ? ARTIFACT_BYTECODE_HASH : null,
        deployedBytes: matchesArtifact ? (artifact as { deployedBytes: number }).deployedBytes : null,
        withinSizeLimit: matchesArtifact ? ((artifact as { deployedBytes: number }).deployedBytes <= 24576 ? 1 : 0) : 0,
        warnings,
        status: matchesArtifact ? 'ok' : 'source-differs-from-artifact',
        matchesArtifact,
      }
      await env.DB.prepare(
        'INSERT INTO compile_jobs (source_hash, compiler_version, bytecode_hash, deployed_bytes, within_size_limit, warnings_json, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(job.sourceHash, job.compiler, job.bytecodeHash, job.deployedBytes, job.withinSizeLimit, JSON.stringify(warnings), job.status, authed).run()
      await audit(env, authed, 'studio.compile', `StelixVault compiled with solc ${SOLC_PINNED} — ${job.status}`)
      return json({ ok: true, ...job })
    }
    if (path === '/api/admin/compile/latest' && req.method === 'GET') {
      const row = await env.DB.prepare('SELECT * FROM compile_jobs ORDER BY id DESC LIMIT 1').first()
      return json({ job: row ?? null, artifactSourceHash: ARTIFACT_SOURCE_HASH, artifactBytecodeHash: ARTIFACT_BYTECODE_HASH })
    }
    if (path === '/api/admin/deploy/prepare' && req.method === 'POST') {
      const body = await readJson(req)
      const { params, errors } = validateDeployParams(body)
      if (!params) return json({ error: 'invalid deploy parameters', details: errors }, 400)
      const chain = await env.DB.prepare('SELECT * FROM chains WHERE id = ?').bind(params.chainId).first<ChainRow>()
      if (!chain) return json({ error: 'chain not found in Chain Manager' }, 400)
      if (params.env === 'mainnet') {
        const gate = await mainnetGate(env, params.chainId)
        const bypassed = await isGateBypassed(env)
        if (!gate.pass && !bypassed) return json({ error: 'Mainnet gate not passed', reasons: gate.reasons }, 403)
        if (!bypassed && String(body.confirmation ?? '') !== mainnetConfirmPhrase(chain.name)) {
          return json({ error: `Typed confirmation must read exactly: ${mainnetConfirmPhrase(chain.name)}` }, 403)
        }
        if (bypassed) await audit(env, authed, 'studio.deploy_prepare_bypass', `Mainnet deploy prepared for ${chain.name} with the gate bypassed.`)
      }
      const sourceHash = String(body.sourceHash ?? '')
      if (sourceHash && sourceHash !== ARTIFACT_SOURCE_HASH) {
        return json({ error: 'Source hash does not match the compiled artifact. Recompile with `npm run compile:contract` first.' }, 400)
      }
      const rpcUrl = (chain.rpc_urls.split(',')[0] ?? '').trim()
      const deployNote = params.env === 'mainnet'
        ? 'The deploy itself is broadcast by the Foundry deployer flow with a mainnet deployer key (never stored here). After it confirms, register the address with POST /api/admin/deploy/register — the Worker verifies on-chain code and explorer source status before writing anything to D1.'
        : 'The deploy itself is broadcast by the Foundry deployer flow with a testnet-only key (never stored here). After it confirms, register the address with POST /api/admin/deploy/register — the Worker verifies on-chain code and explorer source status before writing anything to D1.'
      return json({
        ok: true,
        chain: chain.name,
        env: params.env,
        params,
        deployCommand: [
          'cd contracts',
          `CHAIN=${params.chainId} OWNER=${params.owner} KEEPER=${params.keeper} ROUTER=${params.router} PRICE_FEED=${params.priceFeed} PENALTY_RECIPIENT=${params.penaltyRecipient} FEE_RECIPIENT=${params.feeRecipient} FEE_BPS=${params.autoSellFeeBps}`,
          'forge script script/DeployStelixVault.s.sol --rpc-url $RPC_URL --broadcast',
        ].join(' '),
        note: deployNote,
        rpcUrl,
      })
    }
    if (path === '/api/admin/deploy/verify' && req.method === 'POST') {
      const body = await readJson(req)
      const chainId = String(body.chainId ?? '')
      const address = String(body.address ?? '')
      if (!chainId || !isAddress(address)) return json({ error: 'chainId and a valid contract address are required' }, 400)
      const chain = await env.DB.prepare('SELECT * FROM chains WHERE id = ?').bind(chainId).first<ChainRow>()
      if (!chain) return json({ error: 'chain not found' }, 404)
      const rpcUrl = (chain.rpc_urls.split(',')[0] ?? '').trim()
      let code = '0x'
      try {
        const result = await rpcCall(rpcUrl, 'eth_getCode', [address, 'latest'])
        if (typeof result === 'string') code = result
      } catch {
        return json({ error: 'Chain RPC unreachable — could not verify contract code.' }, 502)
      }
      const codePresent = code !== '0x' && code !== '0x0' && !/^0x0+$/.test(code) && code.length > 2
      const explorer = await explorerSourceVerified(env, chain, address)
      return json({
        ok: true, chain: chain.name, address,
        codePresent,
        codeLength: code.length > 2 ? (code.length - 2) / 2 : 0,
        sourceVerified: explorer.sourceVerified,
        explorerChecked: explorer.checked,
        note: explorer.note,
        explorerUrl: `${chain.explorer_url.replace(/\/$/, '')}/address/${address}`,
      })
    }
    if (path === '/api/admin/deploy/register' && req.method === 'POST') {
      const body = await readJson(req)
      const { params, errors } = validateDeployParams(body)
      if (!params) return json({ error: 'invalid deploy parameters', details: errors }, 400)
      if (!params.address) return json({ error: 'address is required to register a deployment' }, 400)
      if (params.sourceHash !== ARTIFACT_SOURCE_HASH) {
        return json({ error: 'sourceHash does not match the compiled artifact (solc 0.8.24). Only the exact compiled source can be registered.' }, 400)
      }
      const chain = await env.DB.prepare('SELECT * FROM chains WHERE id = ?').bind(params.chainId).first<ChainRow>()
      if (!chain) return json({ error: 'chain not found in Chain Manager' }, 404)
      if (params.env === 'mainnet') {
        const gate = await mainnetGate(env, params.chainId)
        const bypassed = await isGateBypassed(env)
        if (!gate.pass && !bypassed) return json({ error: 'Mainnet gate not passed', reasons: gate.reasons }, 403)
        if (!bypassed && String(body.confirmation ?? '') !== mainnetConfirmPhrase(chain.name)) {
          return json({ error: `Typed confirmation must read exactly: ${mainnetConfirmPhrase(chain.name)}` }, 403)
        }
        if (bypassed) await audit(env, authed, 'studio.deploy_register_bypass', `StelixVault mainnet registration for ${chain.name} with the gate bypassed.`)
      }
      // Already registered? A re-register of the same vault with the same
      // constructor values is a no-op confirmation — it must NOT depend
      // on the chain RPC. The mainnet vault was registered directly in
      // D1 on 2026-11-27 after the auto-save failed on a transient RPC
      // error, and tapping "Deploy to mainnet" afterwards kept failing
      // on the RPC check even though nothing was left to save.
      const existing = await env.DB.prepare('SELECT parameters_json FROM deployments WHERE chain_id = ? AND address = ?').bind(params.chainId, params.address).first<{ parameters_json: string }>()
      if (existing) {
        let same = false
        try {
          const stored = JSON.parse(existing.parameters_json) as Record<string, unknown>
          const fields = ['owner', 'keeper', 'router', 'priceFeed', 'penaltyRecipient', 'feeRecipient'] as const
          const p = params as unknown as Record<string, unknown>
          same = fields.every((k) => String(stored[k] ?? '').toLowerCase() === String(p[k] ?? '').toLowerCase())
            && Number(stored.autoSellFeeBps) === params.autoSellFeeBps
        } catch { same = false }
        if (!same) return json({ error: 'This address is already registered on this chain with different constructor values. Deploy a new vault or register a different address.' }, 400)
        await env.DB.prepare('UPDATE chains SET vault_address = ?, updated_at = datetime(\'now\') WHERE id = ?').bind(params.address, params.chainId).run()
        await bumpSync(env)
        await audit(env, authed, 'studio.deploy_register', `StelixVault ${params.env} re-registered on ${chain.name} at ${params.address} (already in the database).`)
        return json({
          ok: true, chain: chain.name, address: params.address, verificationStatus: 'already-registered',
          note: 'This vault was already registered — no on-chain check was needed.',
          explorerUrl: `${chain.explorer_url.replace(/\/$/, '')}/address/${params.address}`,
        })
      }
      const rpcUrl = (chain.rpc_urls.split(',')[0] ?? '').trim()
      let code = '0x'
      try {
        const result = await rpcCall(rpcUrl, 'eth_getCode', [params.address, 'latest'])
        if (typeof result === 'string') code = result
      } catch {
        return json({ error: 'Chain RPC unreachable — the address could not be verified on-chain.' }, 502)
      }
      if (code === '0x' || code === '0x0' || /^0x0+$/.test(code) || code.length <= 2) {
        return json({ error: 'No contract code exists at this address on this chain. Check the chain and address.' }, 400)
      }
      const explorer = await explorerSourceVerified(env, chain, params.address)
      const verificationStatus = explorer.sourceVerified ? 'verified' : 'code-verified'
      await env.DB.prepare(
        'INSERT INTO deployments (chain_id, address, tx_hash, compiler_version, bytecode_hash, artifact_hash, parameters_json, verification_status, env) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(params.chainId, params.address, params.txHash ?? null, `solc ${SOLC_PINNED}`, ARTIFACT_BYTECODE_HASH, params.sourceHash, JSON.stringify(params), verificationStatus, params.env).run()
      await env.DB.prepare('UPDATE chains SET vault_address = ?, updated_at = datetime(\'now\') WHERE id = ?').bind(params.address, params.chainId).run()
      // A registered vault changes what the wallet reads for this chain.
      await bumpSync(env)
      await audit(env, authed, 'studio.deploy_register', `StelixVault ${params.env} registered on ${chain.name} at ${params.address} (${verificationStatus})`)
      return json({
        ok: true, chain: chain.name, address: params.address, verificationStatus,
        note: explorer.note,
        explorerUrl: `${chain.explorer_url.replace(/\/$/, '')}/address/${params.address}`,
      }, 201)
    }
    if (path === '/api/admin/deployments' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM deployments ORDER BY created_at DESC, id DESC LIMIT 50').all()
      return json({ deployments: results ?? [] })
    }
    // ---- Deploy Presets (migration 0012) ----
    // Saved constructor values, one per (chain_id, env), filled in from
    // the Deploy Presets page and pulled into Contract Studio. Partial
    // presets are allowed (router / priceFeed blank until the V3
    // adapters are deployed); any non-blank address must be valid.
    if (path === '/api/admin/deploy-presets' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM deploy_presets ORDER BY chain_id, env').all()
      return json({ presets: results ?? [] })
    }
    if (path === '/api/admin/deploy-presets' && req.method === 'POST') {
      const body = await readJson(req)
      const { preset, errors } = validateDeployPreset(body)
      if (!preset) return json({ error: 'invalid deploy preset', details: errors }, 400)
      // A blank fee recipient takes the global default from Fees and
      // Limits (admin_settings `fee_recipient`) when one is set — so
      // future vaults route fees there without re-typing it. Existing
      // presets are untouched, and a vault already deployed keeps the
      // recipient in its constructor: no on-chain value changes here.
      let defaultedFeeRecipient = false
      if (!preset.feeRecipient) {
        const globalRecipient = await getSetting(env, 'fee_recipient')
        if (globalRecipient && isAddress(globalRecipient)) {
          preset.feeRecipient = globalRecipient
          defaultedFeeRecipient = true
        }
      }
      await env.DB.prepare(
        `INSERT INTO deploy_presets (chain_id, env, label, owner, keeper, router, price_feed, penalty_recipient, fee_recipient, auto_sell_fee_bps, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(chain_id, env) DO UPDATE SET
           label = excluded.label, owner = excluded.owner, keeper = excluded.keeper,
           router = excluded.router, price_feed = excluded.price_feed,
           penalty_recipient = excluded.penalty_recipient, fee_recipient = excluded.fee_recipient,
           auto_sell_fee_bps = excluded.auto_sell_fee_bps, updated_by = excluded.updated_by,
           updated_at = datetime('now')`,
      ).bind(preset.chainId, preset.env, preset.label, preset.owner, preset.keeper, preset.router, preset.priceFeed, preset.penaltyRecipient, preset.feeRecipient, preset.autoSellFeeBps, authed).run()
      await audit(env, authed, 'studio.preset_save', `Deploy preset saved for ${preset.chainId} (${preset.env})${defaultedFeeRecipient ? ' — fee recipient defaulted from the global Fees setting' : ''}`)
      return json({ ok: true, preset }, 201)
    }
    if (path === '/api/admin/deploy-presets' && req.method === 'DELETE') {
      const chainId = (url.searchParams.get('chainId') ?? '').trim()
      const envParam = url.searchParams.get('env') ?? ''
      if (!chainId || (envParam !== 'testnet' && envParam !== 'mainnet')) return json({ error: 'chainId and env (testnet/mainnet) are required' }, 400)
      await env.DB.prepare('DELETE FROM deploy_presets WHERE chain_id = ? AND env = ?').bind(chainId, envParam).run()
      await audit(env, authed, 'studio.preset_delete', `Deploy preset deleted for ${chainId} (${envParam})`)
      return json({ ok: true })
    }
    if (path === '/api/admin/deploy/gate/attest' && req.method === 'POST') {
      const body = await readJson(req)
      const chainId = String(body.chainId ?? '')
      const kind = String(body.kind ?? '')
      const note = String(body.note ?? '')
      if (!chainId || kind !== 'smoke') return json({ error: 'chainId and kind=smoke are required' }, 400)
      const chain = await env.DB.prepare('SELECT id FROM chains WHERE id = ?').bind(chainId).first()
      if (!chain) return json({ error: 'chain not found' }, 404)
      await env.DB.prepare('INSERT INTO gate_attestations (chain_id, kind, attested_by, note) VALUES (?, ?, ?, ?)').bind(chainId, kind, authed, note).run()
      await audit(env, authed, 'studio.gate_attest', `Small-value smoke-test attestation recorded for ${chainId}: ${note}`)
      return json({ ok: true }, 201)
    }
    // ---- Mainnet gate bypass (migration 0016) ----
    // Makes the mainnet gate optional, at the admin's explicit choice.
    // Default off (no row = enforced). Every flip is audit-logged, and
    // every prepare / register that runs while bypassed is audit-logged
    // too. The bypass skips the audit / verified-testnet / smoke /
    // typed-confirmation checks only — on-chain code verification still
    // runs on register, and the typed phrase is still accepted.
    if (path === '/api/admin/gate-bypass' && req.method === 'GET') {
      return json({ bypassed: await isGateBypassed(env) })
    }
    if (path === '/api/admin/gate-bypass' && req.method === 'POST') {
      const body = await readJson(req)
      const bypassed = body.bypassed === true
      await setSetting(env, 'mainnet_gate_bypass', bypassed ? '1' : '0')
      await audit(env, authed, bypassed ? 'admin.gate_bypass_on' : 'admin.gate_bypass_off', bypassed
        ? 'Mainnet gate bypassed — mainnet vault deploys no longer require the audit / testnet / smoke checks.'
        : 'Mainnet gate re-enabled — mainnet vault deploys require the full gate again.')
      return json({ ok: true, bypassed })
    }

    // ---- Contract Audit (automated static audit + independent audits) ----
    if (path === '/api/admin/audit/run' && req.method === 'POST') {
      const body = await readJson(req)
      const source = String(body.source ?? '')
      if (!source || !source.includes('contract StelixVault')) {
        return json({ error: 'source must contain the StelixVault contract' }, 400)
      }
      const result = runStaticAudit(source)
      result.sourceHash = await sha256Hex(source)
      const run = await env.DB.prepare(
        'INSERT INTO audit_runs (source_hash, compiler, verdict, counts_json, findings_json, created_by) VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(result.sourceHash, result.compiler, result.verdict, JSON.stringify(result.counts), JSON.stringify(result.findings), authed).run()
      const id = (run as unknown as { meta?: { last_row_id?: number } }).meta?.last_row_id ?? null
      await audit(env, authed, 'contract_audit.run', `Automated audit run ${id ?? ''}: verdict ${result.verdict}, ${result.openCriticalHigh} open critical/high`)
      return json({ ok: true, runId: id, ...result }, 201)
    }
    if (path === '/api/admin/audit/runs' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM audit_runs ORDER BY id DESC LIMIT 20').all()
      return json({ runs: results ?? [] })
    }
    const auditRunMatch = /^\/api\/admin\/audit\/runs\/(\d+)$/.exec(path)
    if (auditRunMatch && req.method === 'GET') {
      const row = await env.DB.prepare('SELECT * FROM audit_runs WHERE id = ?').bind(Number(auditRunMatch[1])).first()
      if (!row) return json({ error: 'audit run not found' }, 404)
      return json({ run: row })
    }
    if (auditRunMatch && req.method === 'PATCH') {
      const body = await readJson(req)
      const findingId = String(body.findingId ?? '')
      const status = String(body.status ?? '')
      if (!findingId || !['open', 'mitigated', 'accepted'].includes(status)) {
        return json({ error: 'findingId and status (open, mitigated or accepted) are required' }, 400)
      }
      const row = await env.DB.prepare('SELECT * FROM audit_runs WHERE id = ?').bind(Number(auditRunMatch[1])).first<{
        findings_json: string
        verdict: string
      }>()
      if (!row) return json({ error: 'audit run not found' }, 404)
      const findings = JSON.parse(row.findings_json) as AuditFinding[]
      const finding = findings.find((f) => f.id === findingId)
      if (!finding) return json({ error: 'finding not found in this run' }, 404)
      finding.status = status as AuditFinding['status']
      const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 } as Record<string, number>
      for (const f of findings) counts[f.severity] = (counts[f.severity] ?? 0) + 1
      const openCriticalHigh = findings.filter((f) => (f.severity === 'critical' || f.severity === 'high') && f.status === 'open').length
      const verdict = openCriticalHigh === 0 ? 'pass' : 'fail'
      await env.DB.prepare('UPDATE audit_runs SET verdict = ?, counts_json = ?, findings_json = ? WHERE id = ?').bind(verdict, JSON.stringify(counts), JSON.stringify(findings), Number(auditRunMatch[1])).run()
      await audit(env, authed, 'contract_audit.finding', `Finding ${findingId} in run ${auditRunMatch[1]} marked ${status}`)
      return json({ ok: true, verdict, openCriticalHigh, findings })
    }
    if (path === '/api/admin/audit/external' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM external_audits ORDER BY id DESC LIMIT 20').all()
      return json({ audits: results ?? [] })
    }
    if (path === '/api/admin/audit/external' && req.method === 'POST') {
      const body = await readJson(req)
      const auditor = String(body.auditor ?? '').trim()
      const auditDate = String(body.auditDate ?? body.audit_date ?? '').trim()
      const scope = String(body.scope ?? '').trim()
      const verdict = String(body.verdict ?? '')
      const reportUrl = body.reportUrl ? String(body.reportUrl) : null
      const reportRef = body.reportRef ? String(body.reportRef) : null
      if (!auditor || !auditDate || !scope) return json({ error: 'auditor, auditDate and scope are required' }, 400)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(auditDate)) return json({ error: 'auditDate must be YYYY-MM-DD' }, 400)
      if (!['pass', 'fail', 'passed-with-notes'].includes(verdict)) return json({ error: 'verdict must be pass, passed-with-notes or fail' }, 400)
      if (reportUrl && !/^https?:\/\//.test(reportUrl)) return json({ error: 'reportUrl must be an http(s) link' }, 400)
      if (!reportUrl && !reportRef) return json({ error: 'A report link or a stored report reference is required — do not record an audit without evidence.' }, 400)
      const run = await env.DB.prepare(
        'INSERT INTO external_audits (auditor, audit_date, scope, verdict, report_url, report_ref, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(auditor, auditDate, scope, verdict, reportUrl, reportRef, authed).run()
      const id = (run as unknown as { meta?: { last_row_id?: number } }).meta?.last_row_id ?? null
      await audit(env, authed, 'contract_audit.external', `Independent audit recorded: ${auditor}, ${auditDate}, verdict ${verdict}`)
      return json({ ok: true, id }, 201)
    }
    if (path === '/api/admin/audit/external' && req.method === 'DELETE') {
      const id = url.searchParams.get('id')
      if (!id) return json({ error: 'id required' }, 400)
      await env.DB.prepare('DELETE FROM external_audits WHERE id = ?').bind(Number(id)).run()
      await audit(env, authed, 'contract_audit.external_delete', `Independent audit record id ${id} deleted`)
      return json({ ok: true })
    }
    if (path === '/api/admin/audit/gate' && req.method === 'GET') {
      const latestRun = await env.DB.prepare('SELECT * FROM audit_runs ORDER BY id DESC LIMIT 1').first()
      const { results: externals } = await env.DB.prepare('SELECT * FROM external_audits ORDER BY id DESC LIMIT 10').all()
      let automatedPass = false
      let openCriticalHigh = 0
      if (latestRun) {
        try {
          const findings = JSON.parse((latestRun as { findings_json: string }).findings_json) as AuditFinding[]
          openCriticalHigh = findings.filter((f) => (f.severity === 'critical' || f.severity === 'high') && f.status === 'open').length
          automatedPass = (latestRun as { verdict: string }).verdict === 'pass' && openCriticalHigh === 0
        } catch { automatedPass = false }
      }
      const externalPass = (externals ?? []).some((e) => (e as { verdict: string }).verdict === 'pass')
      return json({
        automated: { latestRun: latestRun ?? null, pass: automatedPass, openCriticalHigh },
        external: { audits: externals ?? [], pass: externalPass },
        gatePass: automatedPass || externalPass,
        note: 'Automated audit is NOT a substitute for an independent human audit. Mainnet requires a passing automated audit OR a recorded passing independent audit, plus a verified testnet deployment and a smoke-test attestation.',
      })
    }

    // ---- Multisig creator (Safe protocol) ----
    // Prepare -> owners create the Safe in their own wallet (Safe web app /
    // Safe CLI / `cast safe create`) -> confirm. The Worker never deploys
    // a Safe and never holds a private key. A Safe address is recorded
    // only after on-chain verification: contract code present at the
    // address plus getThreshold() and getOwners() matching the prepared
    // set, read from the chain's own RPC. Only a deployed Safe can be
    // used as the StelixVault Owner in Contract Studio.
    const multisigIdMatch = /^\/api\/admin\/multisigs\/(\d+)(\/(predicted|confirm))?$/.exec(path)
    if (path === '/api/admin/multisigs' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM multisigs ORDER BY created_at DESC, id DESC LIMIT 100').all()
      return json({ multisigs: results ?? [] })
    }
    if (path === '/api/admin/multisigs' && req.method === 'POST') {
      const body = await readJson(req)
      const { multisig, errors } = validateMultisigInput(body)
      if (!multisig) return json({ error: 'invalid multisig', details: errors }, 400)
      // Chain-agnostic (2026-11-27): a multisig is prepared once, for all
      // EVM chains — no Chain Manager row is needed or checked. Its
      // chain_id is always 'evm' (see lib/multisig.ts).
      const run = await env.DB.prepare(
        'INSERT INTO multisigs (chain_id, label, owners_json, threshold, salt_nonce, status, predicted_address, safe_address, deploy_tx_hash, factory_address, singleton_address, safe_version, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(
        multisig.chainId, multisig.label, JSON.stringify(multisig.owners), multisig.threshold,
        multisig.saltNonce, 'prepared', multisig.predictedAddress, null, null,
        multisig.factoryAddress, multisig.singletonAddress, multisig.safeVersion, authed,
      ).run()
      const id = (run as unknown as { meta?: { last_row_id?: number } }).meta?.last_row_id ?? null
      await audit(env, authed, 'multisig.prepare', `Multisig prepared for all EVM chains: ${multisig.threshold}-of-${multisig.owners.length} (id ${id ?? ''}) — not deployed yet, no Safe address recorded`)
      return json({ ok: true, id }, 201)
    }
    if (multisigIdMatch && multisigIdMatch[2] === '/predicted' && req.method === 'POST') {
      const id = Number(multisigIdMatch[1])
      const row = await env.DB.prepare('SELECT * FROM multisigs WHERE id = ?').bind(id).first<{ status: string }>()
      if (!row) return json({ error: 'multisig not found' }, 404)
      if (row.status !== 'prepared') return json({ error: 'This multisig is already deployed — its Safe address is fixed and cannot be changed to a prediction.' }, 409)
      const body = await readJson(req)
      const predicted = String(body.predictedAddress ?? body.predicted_address ?? '').trim()
      if (!isAddress(predicted)) return json({ error: 'predictedAddress must be a valid 0x address (paste the address the Safe app shows before you deploy)' }, 400)
      await env.DB.prepare('UPDATE multisigs SET predicted_address = ? WHERE id = ?').bind(predicted.toLowerCase(), id).run()
      await audit(env, authed, 'multisig.predicted', `Multisig id ${id}: predicted Safe address ${predicted.toLowerCase()} recorded (not deployed yet — not usable as vault Owner)`)
      return json({ ok: true, id, predictedAddress: predicted.toLowerCase() })
    }
    if (multisigIdMatch && multisigIdMatch[2] === '/confirm' && req.method === 'POST') {
      const id = Number(multisigIdMatch[1])
      const row = await env.DB.prepare('SELECT * FROM multisigs WHERE id = ?').bind(id).first<{
        chain_id: string
        owners_json: string
        threshold: number
        status: string
      }>()
      if (!row) return json({ error: 'multisig not found' }, 404)
      if (row.status === 'deployed') return json({ error: 'This multisig is already deployed and recorded — it cannot be confirmed twice.' }, 409)
      const body = await readJson(req)
      const safeAddress = String(body.safeAddress ?? body.safe_address ?? '').trim()
      const txHash = body.txHash ? String(body.txHash) : null
      if (!isAddress(safeAddress)) return json({ error: 'safeAddress must be a valid 0x address' }, 400)
      if (txHash !== null && !isTxHash(txHash)) return json({ error: 'txHash must be a valid 0x transaction hash' }, 400)
      let owners: string[]
      try {
        owners = JSON.parse(row.owners_json) as string[]
      } catch {
        return json({ error: 'Stored owners for this multisig are corrupt — delete it and prepare it again.' }, 500)
      }
      // One Safe, globally: the same CREATE2 address on every EVM chain,
      // so it must never be recorded twice, on any chain.
      const duplicate = await env.DB.prepare('SELECT id FROM multisigs WHERE safe_address = ?').bind(safeAddress.toLowerCase()).first()
      if (duplicate) return json({ error: 'This Safe address is already recorded as a deployed multisig.' }, 409)
      // Verify on ONE EVM chain — whichever one the Safe was deployed on.
      // The Worker tries every EVM chain in Chain Manager (Solana is
      // skipped: Safe is EVM-only) until it finds contract code at the
      // address whose getThreshold/getOwners match the prepared plan.
      // The chain it is found on is recorded as verified_chain_id; the
      // Safe is then the vault Owner for ALL EVM chains, not just that one.
      const evmChains = (await getChains(env)).filter((c) => c.id !== 'solana')
      if (evmChains.length === 0) return json({ error: 'No EVM chain is configured in Chain Manager — add one before confirming.' }, 400)
      const want = [...owners].map((o) => o.toLowerCase()).sort()
      let verifiedChainId: string | null = null
      let codeFoundOn: string | null = null
      let mismatchOn: { chainId: string; threshold: number; ownerCount: number } | null = null
      let rpcReachable = false
      for (const chain of evmChains) {
        const rpcUrl = (chain.rpc_urls.split(',')[0] ?? '').trim()
        if (!rpcUrl.startsWith('https://')) continue
        let code = '0x'
        try {
          const result = await rpcCall(rpcUrl, 'eth_getCode', [safeAddress, 'latest'])
          if (typeof result === 'string') code = result
          rpcReachable = true
        } catch {
          continue // This chain's RPC is down — try the next EVM chain.
        }
        if (code === '0x' || code === '0x0' || /^0x0+$/.test(code) || code.length <= 2) continue
        codeFoundOn = chain.id
        // 2. On-chain threshold must equal the prepared threshold.
        // 3. On-chain owners must equal the prepared owner set.
        let onChainThreshold: number
        let onChainOwners: string[]
        try {
          const thresholdHex = await ethCall(rpcUrl, safeAddress, '0x0d582f13')
          onChainThreshold = Number(hexToBigInt(thresholdHex.slice(0, 2 + 64)))
          const ownersHex = await ethCall(rpcUrl, safeAddress, '0xa0e67e2b')
          onChainOwners = decodeAddressArray(ownersHex)
        } catch {
          continue // Could not read this Safe's config here — try the next chain.
        }
        const got = [...onChainOwners].map((o) => o.toLowerCase()).sort()
        if (onChainThreshold !== row.threshold || want.length !== got.length || want.some((o, i) => o !== got[i])) {
          mismatchOn = { chainId: chain.id, threshold: onChainThreshold, ownerCount: onChainOwners.length }
          continue
        }
        verifiedChainId = chain.id
        break
      }
      if (!verifiedChainId) {
        if (!rpcReachable) return json({ error: 'No EVM chain RPC was reachable — the Safe could not be verified on-chain. Try again when an RPC is reachable.' }, 502)
        if (mismatchOn) {
          return json({ error: `On-chain threshold is ${mismatchOn.threshold}-of-${mismatchOn.ownerCount} on ${mismatchOn.chainId}, but this multisig was prepared as ${row.threshold}-of-${owners.length}. This Safe does not match the prepared multisig.` }, 400)
        }
        if (codeFoundOn) {
          return json({ error: 'On-chain owners do not match the prepared owners. This Safe does not match the prepared multisig — check the Safe address.' }, 400)
        }
        return json({ error: 'No contract code exists at this address on any EVM chain. The Safe has not been deployed yet — deploy it in your wallet first, then confirm.' }, 400)
      }
      await env.DB.prepare(
        "UPDATE multisigs SET status = ?, safe_address = ?, deploy_tx_hash = ?, verified_chain_id = ?, deployed_at = datetime('now') WHERE id = ?",
      ).bind('deployed', safeAddress.toLowerCase(), txHash, verifiedChainId, id).run()
      await audit(env, authed, 'multisig.confirm', `Multisig id ${id} deployed and verified on-chain on ${verifiedChainId}: Safe ${safeAddress.toLowerCase()} (${row.threshold}-of-${owners.length}) — usable as vault Owner on all EVM chains`)
      return json({ ok: true, id, safeAddress: safeAddress.toLowerCase(), chain: verifiedChainId, verifiedChainId, threshold: row.threshold, owners }, 201)
    }
    if (multisigIdMatch && !multisigIdMatch[2] && req.method === 'DELETE') {
      const id = Number(multisigIdMatch[1])
      const row = await env.DB.prepare('SELECT * FROM multisigs WHERE id = ?').bind(id).first<{ status: string }>()
      if (!row) return json({ error: 'multisig not found' }, 404)
      if (row.status !== 'prepared') return json({ error: 'A deployed multisig is a permanent record — it cannot be deleted. Only a prepared (not yet deployed) multisig can be discarded.' }, 409)
      await env.DB.prepare('DELETE FROM multisigs WHERE id = ?').bind(id).run()
      await audit(env, authed, 'multisig.delete', `Prepared multisig id ${id} deleted (never deployed)`)
      return json({ ok: true })
    }

    // ---- Audit log + backup ----
    if (path === '/api/admin/audit' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM audit_log ORDER BY created_at DESC, id DESC LIMIT 100').all()
      return json({ audit: results ?? [] })
    }
    if (path === '/api/admin/backup' && req.method === 'GET') {
      const chains = await getChains(env)
      const { results: deployments } = await env.DB.prepare('SELECT * FROM deployments ORDER BY id DESC LIMIT 100').all()
      const { results: fees } = await env.DB.prepare('SELECT * FROM fee_versions ORDER BY version DESC LIMIT 20').all()
      const { results: configs } = await env.DB.prepare('SELECT id, version, published_by, created_at FROM config_versions ORDER BY id DESC LIMIT 20').all()
      const { results: runs } = await env.DB.prepare('SELECT * FROM audit_runs ORDER BY id DESC LIMIT 20').all()
      const { results: externals } = await env.DB.prepare('SELECT * FROM external_audits ORDER BY id DESC LIMIT 20').all()
      const { results: launches } = await env.DB.prepare('SELECT * FROM launches ORDER BY id DESC LIMIT 100').all()
      await audit(env, authed, 'admin.backup', 'Backup export downloaded (config + deployments, no secrets)')
      return json({
        exportedAt: new Date().toISOString(),
        chains, deployments: deployments ?? [], feeVersions: fees ?? [], configVersions: configs ?? [],
        auditRuns: runs ?? [], externalAudits: externals ?? [], launches: launches ?? [],
        note: 'Secrets are never included in a backup export.',
      })
    }

    if (path.startsWith('/api/admin/')) {
      return json({ error: 'admin endpoint not implemented' }, 404)
    }
    if (path.startsWith('/api/')) return json({ error: 'not found' }, 404)

    // SPA: serve static assets, falling back to index.html for app routes.
    const asset = await env.ASSETS.fetch(req)
    if (asset.status !== 404) return asset
    if (!path.includes('.')) {
      return env.ASSETS.fetch(new Request(new URL('/index.html', req.url), req))
    }
    return asset
}
