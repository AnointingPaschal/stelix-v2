// Stelix Admin — Circle User-Controlled Wallets (Arc only, SCA for new wallets).
//
// Sources (read 2026-11-27, developers.circle.com — do not guess shapes):
// - POST /v1/w3s/users { userId } -> 201 { data: { id } } — create a user.
//   userId is the external id (5-50 chars); Circle returns its own UUID id.
// - POST /v1/w3s/users/token { userId } -> { data: { userToken,
//   encryptionKey } } — mint a 60-minute user session token. The userToken
//   goes in the X-User-Token header of every user-scoped call below; the
//   backend mints it, uses it once, and NEVER returns it to any client.
// - POST /v1/w3s/user/initialize (X-User-Token) { idempotencyKey,
//   accountType: "SCA", blockchains: ["ARC"] } -> { data:
//   { challengeId } } — PIN setup + first wallet creation. The
//   accountType is the wallet type the first wallet is created as:
//   new Stelix wallets are SCA (see below); "EOA" is still accepted
//   for older clients and stays valid for wallets already created.
// - POST /v1/w3s/user/sign/typedData (X-User-Token) { idempotencyKey,
//   walletId, data: "<stringified EIP-712 JSON { types, domain,
//   primaryType, message }>", memo? } -> { data: { challengeId } } —
//   sign EIP-712 typed data (Gateway burn intents). The signature is
//   delivered ONLY to the device in the SDK execute() result; the
//   backend never sees it. SCA wallets cannot sign typed data before
//   their first on-chain transaction (Circle docs) — the Gateway
//   deposit is an on-chain transaction, so deposit-first ordering
//   covers this (the app enforces it: see
//   apps/mobile/src/lib/gateway.ts assertCanSignGatewayBurnIntent).
// - POST /v1/w3s/user/wallets (X-User-Token) { idempotencyKey, accountType:
//   "SCA", blockchains, metadata } -> { data: { challengeId } }.
// - POST /v1/w3s/user/transactions/transfer (X-User-Token) {
//   idempotencyKey, walletId, destinationAddress, amounts: ["1.5"],
//   tokenId | tokenAddress, feeLevel } -> { data: { challengeId } }.
//   Amounts are decimal strings in whole token units, not base units.
// - POST /v1/w3s/user/transactions/contractExecution (X-User-Token) {
//   idempotencyKey, walletId, contractAddress, abiFunctionSignature,
//   abiParameters, feeLevel } -> { data: { challengeId } }.
// - GET /v1/w3s/wallets?userId=<circle user id> — list a user's wallets.
// - GET /v1/w3s/transactions/{id} — transaction status.
// - GET /v1/w3s/config/entity -> { data: { appId } } — harmless read used
//   to test the API key and to confirm the App ID Circle reports.
// - Blockchain enum includes ARC and ARC-TESTNET. Auth is always
//   `Authorization: Bearer <CIRCLE_API_KEY>` (format PREFIX:ID:SECRET).
//
// Custody: UCW is non-custodial MPC, challenge-response. The backend
// creates the challenge, the mobile SDK executes it
// (sdk.execute(challengeId)) and the user approves with their PIN. The
// backend NEVER holds a user key share and NEVER signs for a user. A
// Circle wallet cannot auto-sell — auto-sell is the StelixVault contract
// plus the keeper, never the wallet. Scope is Arc only.
//
// Account type (Item 4 — SCA, 2026-11-29): NEW Circle wallets are
// Smart Contract Accounts (accountType "SCA"). An SCA address is
// counterfactual/deterministic — known immediately, usable to receive
// funds before any on-chain deployment — and the contract deploys
// lazily on the wallet's first outbound transaction (that first tx
// pays the deployment gas; per-tx gas is higher than EOA from the
// contract-validation overhead, but on Arc the absolute cost is
// small). Existing EOA wallets CANNOT be converted — only new wallets
// are SCA, and the app handles both types side by side (an EOA wallet
// keeps working exactly as before). Verified 2026-11-29: D1
// circle_users is EMPTY — no Circle user (and therefore no Circle
// wallet of either type) has ever been registered — so the switch is
// clean; nothing was converted and nothing was touched.
//
// Gas Station (Item 4, 2026-11-29): sponsorship is a CONSOLE POLICY,
// not code. There is no SDK call, flag, or per-transaction field for
// it: the installed React Native SDK 2.2.9 exposes no sponsorship /
// paymaster option (WalletSdk.init takes only endpoint + appId +
// settingsManagement; execute takes only challengeIds), and the
// Circle server challenge bodies carry no paymaster field. Once a
// wallet is SCA, a Gas Station policy in Console sponsors its gas
// automatically — the app and Worker send nothing extra. Circle
// Paymaster is NOT built and NOT an option here: it is permissionless
// USDC-for-gas (+10%) on Arbitrum / Avalanche / Base / Ethereum /
// Optimism / Polygon / Unichain — Arc is not listed — and on Arc gas
// is natively USDC anyway. See CIRCLE_GAS_STATION below for the exact
// Console setup + fee model the user must do, and
// apps/mobile/CIRCLE.md for the full checklist.
//
// Honest Arc economics (do not oversell sponsorship): on Arc gas is
// USDC at ~$0.01/tx, and a user who holds USDC to send already holds
// gas. Gas Station on Arc therefore saves the user ~$0.01 per tx and
// only truly matters for a user holding a non-USDC token with zero
// USDC (e.g. locking STX with no USDC for gas). Sponsorship is real
// but low-value on Arc; the bigger SCA wins are batching (deferred —
// see CIRCLE.md) and future-proofing, not fee savings.
import { ARC_USDC } from './arcNetworks'
import { isAddress } from './deployParams'

export const CIRCLE_API_BASE = 'https://api.circle.com'

export const CIRCLE_BLOCKCHAINS = ['ARC-TESTNET', 'ARC'] as const
export type CircleBlockchain = (typeof CIRCLE_BLOCKCHAINS)[number]

export const CIRCLE_CHALLENGE_TYPES = ['initialize', 'createWallet', 'transfer', 'executeContract', 'signTypedData'] as const
export type CircleChallengeType = (typeof CIRCLE_CHALLENGE_TYPES)[number]

/** Circle Gateway (unified USDC balance) — verified addresses, kept
 *  here so the Worker can allowlist the Gateway deposit path (see
 *  isAllowedCircleExecuteContract). Mainnet wallet/minter are the
 *  same address on every EVM chain (CREATE2); testnet differs.
 *  Verified live 2026-11-29 (GET /v1/info on the Gateway API).
 *  Arc USDC is ARC_USDC (0x3600…0000) from ./arcNetworks. */
export const CIRCLE_GATEWAY_WALLET_MAINNET = '0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE'
export const CIRCLE_GATEWAY_MINTER_MAINNET = '0x2222222d7164433c4C09B0b0D809a9b52C04C205'
export const CIRCLE_GATEWAY_WALLET_TESTNET = '0x0077777d7EBA4688BDeF3E311b846F25870A19B9'
export const CIRCLE_GATEWAY_MINTER_TESTNET = '0x0022222ABE238Cc2C7Bb1f21003F0a260052475B'
export const CIRCLE_GATEWAY_WALLETS = [CIRCLE_GATEWAY_WALLET_MAINNET, CIRCLE_GATEWAY_WALLET_TESTNET] as const

export const CIRCLE_FEE_LEVELS = ['LOW', 'MEDIUM', 'HIGH'] as const
export type CircleFeeLevel = (typeof CIRCLE_FEE_LEVELS)[number]

/** Circle wallet account types. New Stelix wallets are SCA; EOA is
 *  the legacy type for wallets created before the 2026-11-29 switch
 *  (none exist yet — D1 circle_users was empty at the switch) and
 *  stays valid wherever an EOA wallet already exists. */
export const CIRCLE_ACCOUNT_TYPES = ['EOA', 'SCA'] as const
export type CircleAccountType = (typeof CIRCLE_ACCOUNT_TYPES)[number]

/** The account type new Circle wallets are created as. */
export const CIRCLE_NEW_WALLET_ACCOUNT_TYPE: CircleAccountType = 'SCA'

/** Gas Station sponsorship facts (Item 4, 2026-11-29 — verified
 *  against Circle docs + the installed SDK 2.2.9). Sponsorship is a
 *  Console policy only: no code, SDK call, or per-transaction field
 *  enables it — an SCA wallet is sponsored automatically once a
 *  policy exists and is active. The admin Circle page renders these
 *  values so the checklist never drifts from this file.
 *  Fee: 5% of the gas fee, paid by the developer, billed in fiat via
 *  credit card. Invoicing: on the 1st of each month OR when
 *  accumulated sponsorship reaches $100, whichever first; 7 days to
 *  pay; unpaid after 7 days, or +$20 further charges, pauses ALL Gas
 *  Station policies (mainnet sponsorship stops). Testnet: Circle
 *  auto-creates a default policy on signup — Arc Testnet daily limit
 *  $50, sponsored token USDC, no billing. */
export const CIRCLE_GAS_STATION = {
  requiresAccountType: 'SCA' as CircleAccountType,
  blockchains: ['ARC', 'ARC-TESTNET'] as const,
  feePercent: 5,
  invoiceDayOfMonth: 1,
  invoiceThresholdUsd: 100,
  paymentWindowDays: 7,
  pauseAfterExtraChargesUsd: 20,
  testnetDailyLimitUsd: 50,
  testnetSponsoredToken: 'USDC',
} as const

/** The Circle App ID is a UUID (Circle Console -> Web3 Services). It is a
 *  PUBLIC identifier, not a secret — only the API key is secret. */
const APP_ID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
export const isValidCircleAppId = (v: unknown): v is string => typeof v === 'string' && APP_ID_RE.test(v.trim())

/** Default Circle App ID, supplied by the user on 2026-11-27. PUBLIC
 *  identifier, not a secret — never put the API key next to it.
 *  Migration 0010 seeds this into circle_config for fresh D1 databases;
 *  the admin Circle page can overwrite it. NOT yet confirmed against
 *  Circle: the API key still returns HTTP 403 on GET
 *  /v1/w3s/config/entity (re-checked 2026-11-27 with the updated key),
 *  so Circle has not reported an appId to compare it with yet — the
 *  GET /api/circle/config check confirms the match once the key works. */
export const DEFAULT_CIRCLE_APP_ID = 'd15deb9f-8d3c-5c06-be01-de05897d30ea'

/** Masked App ID for display: first 8 chars + ellipsis. Never show the
 *  full App ID from the config endpoint, and never show the API key. */
export function maskAppId(appId: string | null | undefined): string | null {
  if (!appId) return null
  return `${appId.slice(0, 8)}…`
}

// ---------------------------------------------------------------------------
// Circle sign-in methods (Item 3 — social login / email OTP, 2026-11-29).
// Config-driven, NOT probed: no SDK call and no Circle API reports
// which auth methods are enabled in Circle Console, so the admin sets
// these flags by hand to mirror exactly what is enabled in Console →
// Wallets → User-Controlled → Configurator → Authentication Methods.
// The wallet renders ONLY the methods switched on here; PIN is the
// default and stays on unless the admin switches it off. A method
// switched on here but not enabled in Console (or missing its native
// setup — google-services.json, Services ID, Facebook App ID) fails at
// sign-in with Circle error 155720 (socialLoginFailed) / 155721
// (loginInfoMissing), and the wallet then hides that method instead of
// retry-looping. Stored in the existing admin_settings key/value store
// (migration 0016) — no new migration. Served to the wallet in
// GET /api/circle/config as `authMethods` — the field name is
// contractual, never rename it.
// ---------------------------------------------------------------------------
export interface CircleAuthMethods {
  pin: boolean
  google: boolean
  apple: boolean
  facebook: boolean
  emailOtp: boolean
}

/** Defaults served when nothing has been saved yet: PIN only. Social
 *  and email methods stay hidden until the admin switches them on —
 *  which must only happen once the matching Console + native setup
 *  exists, or the wallet would offer a sign-in that cannot work. */
export const DEFAULT_CIRCLE_AUTH_METHODS: CircleAuthMethods = {
  pin: true,
  google: false,
  apple: false,
  facebook: false,
  emailOtp: false,
}

/** admin_settings keys for the five flags. */
export const CIRCLE_AUTH_METHOD_KEYS = {
  pin: 'circle_auth_pin',
  google: 'circle_auth_google',
  apple: 'circle_auth_apple',
  facebook: 'circle_auth_facebook',
  emailOtp: 'circle_auth_email_otp',
} as const

export type CircleAuthMethodKey = keyof CircleAuthMethods

/** Normalise the raw admin_settings values (strings, or absent) into
 *  the typed flags the wallet reads. Absent rows read as the PIN-only
 *  defaults. */
export function parseCircleAuthMethods(raw: {
  pin?: string | null
  google?: string | null
  apple?: string | null
  facebook?: string | null
  emailOtp?: string | null
}): CircleAuthMethods {
  return {
    pin: raw.pin === undefined || raw.pin === null ? true : raw.pin === '1',
    google: raw.google === '1',
    apple: raw.apple === '1',
    facebook: raw.facebook === '1',
    emailOtp: raw.emailOtp === '1',
  }
}

/**
 * Validate a partial auth-methods update (only the keys present are
 * checked; absent keys are left untouched by the caller). Each flag
 * must be a boolean (or 0/1). Switching everything off is allowed —
 * the wallet then shows no sign-in method and says so honestly — but
 * it is almost certainly a mistake, so the admin page warns about it.
 */
export function validateCircleAuthMethodsInput(input: unknown): {
  settings: Partial<CircleAuthMethods> | null
  errors: string[]
} {
  const errors: string[] = []
  if (typeof input !== 'object' || input === null) {
    return { settings: null, errors: ['settings must be an object'] }
  }
  const p = input as Record<string, unknown>
  const out: Partial<CircleAuthMethods> = {}
  const keys: CircleAuthMethodKey[] = ['pin', 'google', 'apple', 'facebook', 'emailOtp']
  for (const key of keys) {
    if (key in p) {
      const raw = p[key]
      if (typeof raw === 'boolean') out[key] = raw
      else if (raw === 1 || raw === 0) out[key] = raw === 1
      else errors.push(`${key} must be true or false.`)
    }
  }
  if (errors.length > 0) return { settings: null, errors }
  return { settings: out, errors }
}

// ---------------------------------------------------------------------------
// Device-token + refresh endpoints (Item 3 — social login / email OTP).
// The device token is what the mobile SDK needs before it can run a
// social login or verify an OTP: POST /v1/w3s/users/social/token and
// POST /v1/w3s/users/email/token (API-key-gated, so they live in the
// Worker, never in the app). The email call also triggers Circle
// sending the OTP email (via the SMTP provider configured in
// Console). The refresh call re-issues a login session before its
// 14-day userToken expires: POST /v1/w3s/users/token/refresh.
// ---------------------------------------------------------------------------
export interface CircleDeviceTokenInput {
  idempotencyKey: string
  deviceId: string
  email?: string
}

/**
 * Validate a device-token request body. `email` is required for the
 * email endpoint and forbidden for the social one (the caller picks
 * the shape by route). Pure — the Worker adds the API-key + Circle
 * calls. The idempotencyKey is a UUID the app generates per request
 * so a retry never mints a second device token.
 */
export function validateCircleDeviceTokenInput(
  input: unknown,
  opts: { email: boolean },
): { value: CircleDeviceTokenInput | null; errors: string[] } {
  const errors: string[] = []
  if (typeof input !== 'object' || input === null) {
    return { value: null, errors: ['request must be an object'] }
  }
  const p = input as Record<string, unknown>
  const idempotencyKey = typeof p.idempotencyKey === 'string' ? p.idempotencyKey.trim() : ''
  if (idempotencyKey.length < 5 || idempotencyKey.length > 100) {
    errors.push('idempotencyKey is required — a UUID the app generates per request (5–100 characters).')
  }
  const deviceId = typeof p.deviceId === 'string' ? p.deviceId.trim() : ''
  if (deviceId.length < 1 || deviceId.length > 200) {
    errors.push('deviceId is required — the Circle SDK device id for this install (1–200 characters).')
  }
  let email: string | undefined
  if (opts.email) {
    const raw = typeof p.email === 'string' ? p.email.trim() : ''
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
      errors.push('email must be a valid email address — the OTP is sent to it.')
    } else {
      email = raw.toLowerCase()
    }
  }
  if (errors.length > 0) return { value: null, errors }
  return { value: { idempotencyKey, deviceId, ...(email ? { email } : {}) }, errors: [] }
}

/** The device token pair Circle returns: the SDK needs both to run
 *  performLogin / verifyOTP. Never stored, never logged — returned
 *  once to the device that asked for it. */
export interface CircleDeviceToken {
  deviceToken: string
  deviceEncryptionKey: string
}

/** Parse Circle's { data: { deviceToken, deviceEncryptionKey } }
 *  envelope. Returns null on wrong shape. */
export function parseCircleDeviceToken(body: unknown): CircleDeviceToken | null {
  if (typeof body !== 'object' || body === null) return null
  const data = (body as { data?: unknown }).data
  if (typeof data !== 'object' || data === null) return null
  const d = data as { deviceToken?: unknown; deviceEncryptionKey?: unknown }
  if (typeof d.deviceToken !== 'string' || d.deviceToken === '') return null
  if (typeof d.deviceEncryptionKey !== 'string' || d.deviceEncryptionKey === '') return null
  return { deviceToken: d.deviceToken, deviceEncryptionKey: d.deviceEncryptionKey }
}

export interface CircleRefreshInput {
  userToken: string
  refreshToken: string
  deviceId?: string
}

/**
 * Validate a session-refresh request body. The refreshToken is a
 * secret the app sends to its own backend over HTTPS; the Worker
 * forwards it to Circle and never stores or logs it.
 */
export function validateCircleRefreshInput(input: unknown): {
  value: CircleRefreshInput | null
  errors: string[]
} {
  const errors: string[] = []
  if (typeof input !== 'object' || input === null) {
    return { value: null, errors: ['request must be an object'] }
  }
  const p = input as Record<string, unknown>
  const userToken = typeof p.userToken === 'string' ? p.userToken.trim() : ''
  if (userToken === '') errors.push('userToken is required — the login session token to refresh.')
  const refreshToken = typeof p.refreshToken === 'string' ? p.refreshToken.trim() : ''
  if (refreshToken === '') errors.push('refreshToken is required — the refresh token from the login result.')
  let deviceId: string | undefined
  if (p.deviceId !== undefined) {
    const raw = typeof p.deviceId === 'string' ? p.deviceId.trim() : ''
    if (raw === '' || raw.length > 200) errors.push('deviceId must be a non-empty string of 200 characters or fewer.')
    else deviceId = raw
  }
  if (errors.length > 0) return { value: null, errors }
  return { value: { userToken, refreshToken, ...(deviceId ? { deviceId } : {}) }, errors: [] }
}

/** A refreshed login session: a new userToken + encryptionKey, and a
 *  new refreshToken when Circle rotates it (keep the old one when
 *  Circle returns none). */
export interface CircleRefreshedSession {
  userToken: string
  encryptionKey: string
  refreshToken?: string
}

/** Parse Circle's { data: { userToken, encryptionKey, refreshToken? } }
 *  refresh envelope. Returns null on wrong shape. */
export function parseCircleRefreshedSession(body: unknown): CircleRefreshedSession | null {
  if (typeof body !== 'object' || body === null) return null
  const data = (body as { data?: unknown }).data
  if (typeof data !== 'object' || data === null) return null
  const d = data as { userToken?: unknown; encryptionKey?: unknown; refreshToken?: unknown }
  if (typeof d.userToken !== 'string' || d.userToken === '') return null
  if (typeof d.encryptionKey !== 'string' || d.encryptionKey === '') return null
  return {
    userToken: d.userToken,
    encryptionKey: d.encryptionKey,
    ...(typeof d.refreshToken === 'string' && d.refreshToken !== '' ? { refreshToken: d.refreshToken } : {}),
  }
}

export interface CircleChallengeInput {
  type?: unknown
  userId?: unknown
  /** Wallet account type for initialize / createWallet challenges:
   *  'SCA' for new Stelix wallets, 'EOA' for the legacy type. Absent
   *  means 'EOA' (older mobile clients) — the default is preserved
   *  so existing callers keep working. Any other value is rejected. */
  accountType?: unknown
  /** Login-session userToken (social / email sign-in). When present,
   *  the Worker uses it as the X-User-Token for the Circle call
   *  instead of minting one from the userId mapping — social/email
   *  users have no pre-registered external userId, so there is no
   *  mapping to look up. The token itself identifies the user to
   *  Circle; executing the challenge still needs the user's approval
   *  in the SDK on their own device. */
  userToken?: unknown
  blockchain?: unknown
  walletId?: unknown
  destinationAddress?: unknown
  amount?: unknown
  amounts?: unknown
  tokenId?: unknown
  tokenAddress?: unknown
  /** Convenience alias for tokenAddress (an 0x address) or "USDC" (Arc USDC). */
  token?: unknown
  contractAddress?: unknown
  abiFunctionSignature?: unknown
  /** Alias for abiFunctionSignature, e.g. "lock(uint256,uint256)". */
  function?: unknown
  abiParameters?: unknown
  /** Alias for abiParameters. */
  args?: unknown
  /** EIP-712 typed data for signTypedData: an object { types, domain,
   *  primaryType, message } or its stringified JSON. */
  typedData?: unknown
  /** Optional memo for signTypedData (shown with the signature). */
  memo?: unknown
  feeLevel?: unknown
}

export interface CircleChallengeRequest {
  type: CircleChallengeType
  userId: string
  /** Wallet account type, passed through to Circle for initialize /
   *  createWallet. Always set by validateCircleChallengeInput (the
   *  mobile client's value, or 'EOA' when the client sent none). */
  accountType?: CircleAccountType
  /** Login-session userToken for the token path (social / email).
   *  Absent for the PIN path, which resolves via the userId mapping. */
  userToken?: string
  blockchain: CircleBlockchain
  walletId?: string
  destinationAddress?: string
  amounts?: string[]
  tokenId?: string
  tokenAddress?: string
  contractAddress?: string
  abiFunctionSignature?: string
  abiParameters?: (string | number | boolean | unknown[])[]
  /** Stringified EIP-712 JSON for signTypedData. */
  typedData?: string
  memo?: string
  feeLevel: CircleFeeLevel
}

const isDecimalAmount = (v: unknown): v is string =>
  typeof v === 'string' && /^\d+(\.\d+)?$/.test(v) && Number(v) > 0

/** Validate a challenge request the way validateDeployParams does: pure,
 *  no D1, no network. The Worker adds the checks that need D1 (Circle
 *  user mapping, registered-vault check for executeContract). */
export function validateCircleChallengeInput(input: unknown): { value: CircleChallengeRequest | null; errors: string[] } {
  const errors: string[] = []
  if (typeof input !== 'object' || input === null) return { value: null, errors: ['challenge must be an object'] }
  const p = input as CircleChallengeInput

  if (typeof p.type !== 'string' || !(CIRCLE_CHALLENGE_TYPES as readonly string[]).includes(p.type)) {
    errors.push('type must be initialize, createWallet, transfer, executeContract or signTypedData')
  }
  const type = p.type as CircleChallengeType | undefined

  // Account type: only initialize / createWallet use it (it is the
  // type the wallet is created as), but it is validated whenever
  // present so a bad value can never slip through on any challenge.
  // Absent = 'EOA': older mobile clients send none, and their wallets
  // stay EOA — the switch to SCA is opt-in per creation request, and
  // the current mobile client sends 'SCA' for new wallets.
  let accountType: CircleAccountType = 'EOA'
  if (p.accountType !== undefined) {
    if (typeof p.accountType === 'string' && (CIRCLE_ACCOUNT_TYPES as readonly string[]).includes(p.accountType)) {
      accountType = p.accountType as CircleAccountType
    } else {
      errors.push('accountType must be EOA or SCA')
    }
  }

  // Blockchain: Arc-only. Absent = 'ARC' — the PIN-setup (initialize)
  // request never carried one, so every PIN setup was rejected with
  // the error below and no Circle wallet could ever be created
  // (2026-11-29). An explicitly wrong value still errors.
  let blockchain: CircleBlockchain = 'ARC'
  if (p.blockchain !== undefined) {
    if (typeof p.blockchain === 'string' && (CIRCLE_BLOCKCHAINS as readonly string[]).includes(p.blockchain)) {
      blockchain = p.blockchain as CircleBlockchain
    } else {
      errors.push('blockchain must be ARC-TESTNET or ARC — Circle is Arc-only for now')
    }
  }

  const userId = typeof p.userId === 'string' ? p.userId.trim() : ''
  // Token path (social / email login): the login userToken identifies
  // the user to Circle, so userId is only the app's local derived key
  // (e.g. `social:Google:<uuid>` / `email:<address>`) — optional, and
  // allowed up to 200 characters because an email key can be long.
  // PIN path: userId is the registered external id, 5–50 characters.
  const userToken = typeof p.userToken === 'string' ? p.userToken.trim() : ''
  if (userToken !== '') {
    if (userId.length > 200) {
      errors.push('userId is too long (200 characters maximum)')
    }
  } else if (userId.length < 5 || userId.length > 50) {
    errors.push('userId is required (5–50 characters) — the Stelix user id already registered with Circle')
  }

  const walletId = typeof p.walletId === 'string' ? p.walletId.trim() : ''
  if ((type === 'transfer' || type === 'executeContract' || type === 'signTypedData') && !walletId) {
    errors.push('walletId is required for transfer, executeContract and signTypedData challenges')
  }
  if (walletId.length > 100) errors.push('walletId is too long')

  let destinationAddress: string | undefined
  if (type === 'transfer') {
    if (!isAddress(p.destinationAddress)) errors.push('destinationAddress must be a valid 0x address')
    else destinationAddress = p.destinationAddress as string
  }

  let amounts: string[] | undefined
  if (type === 'transfer') {
    if (Array.isArray(p.amounts) && p.amounts.length > 0 && p.amounts.every(isDecimalAmount)) {
      amounts = p.amounts as string[]
    } else if (isDecimalAmount(p.amount)) {
      amounts = [p.amount as string]
    } else {
      errors.push('amount is required — a decimal string in whole token units, greater than 0 (e.g. "1.5" for 1.5 USDC)')
    }
  }

  let tokenId: string | undefined
  let tokenAddress: string | undefined
  if (type === 'transfer') {
    if (typeof p.tokenId === 'string' && p.tokenId.trim() !== '') tokenId = p.tokenId.trim()
    if (typeof p.tokenAddress === 'string' && p.tokenAddress.trim() !== '') {
      if (!isAddress(p.tokenAddress)) errors.push('tokenAddress must be a valid 0x address')
      else tokenAddress = p.tokenAddress as string
    } else if (typeof p.token === 'string' && p.token.trim() !== '') {
      const t = p.token.trim()
      // Regex test, not the isAddress type guard: t is already a string,
      // so the guard would narrow it to never in the else branch.
      if (/^0x[0-9a-fA-F]{40}$/.test(t)) tokenAddress = t
      else if (t.toUpperCase() === 'USDC') tokenAddress = ARC_USDC
      else errors.push('token must be a token contract address or "USDC" (Arc USDC)')
    }
    if (!tokenId && !tokenAddress) {
      errors.push(`tokenId or tokenAddress is required — for Arc USDC use ${ARC_USDC}`)
    }
  }

  let contractAddress: string | undefined
  let abiFunctionSignature: string | undefined
  let abiParameters: (string | number | boolean | unknown[])[] | undefined
  if (type === 'executeContract') {
    if (!isAddress(p.contractAddress)) errors.push('contractAddress must be a valid 0x address')
    else contractAddress = p.contractAddress as string
    const fn = typeof p.abiFunctionSignature === 'string' ? p.abiFunctionSignature.trim()
      : typeof p.function === 'string' ? p.function.trim() : ''
    if (!fn) errors.push('abiFunctionSignature (or "function") is required, e.g. "lock(uint256,uint256)"')
    else abiFunctionSignature = fn
    const args = p.abiParameters !== undefined ? p.abiParameters : p.args
    if (args !== undefined && !Array.isArray(args)) errors.push('abiParameters (or "args") must be an array')
    else if (Array.isArray(args)) abiParameters = args as (string | number | boolean | unknown[])[]
  }

  let typedData: string | undefined
  let memo: string | undefined
  if (type === 'signTypedData') {
    // Accept the object or its stringified JSON; the Circle API takes
    // the string, so the request always carries the string form.
    let parsed: unknown = p.typedData
    if (typeof parsed === 'string') {
      try {
        parsed = JSON.parse(parsed)
      } catch {
        parsed = null
      }
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof (parsed as { primaryType?: unknown }).primaryType !== 'string' ||
      typeof (parsed as { domain?: unknown }).domain !== 'object' ||
      typeof (parsed as { message?: unknown }).message !== 'object'
    ) {
      errors.push('typedData must be EIP-712 JSON with domain, primaryType and message')
    } else {
      typedData = typeof p.typedData === 'string' ? p.typedData : JSON.stringify(parsed)
    }
    if (p.memo !== undefined) {
      if (typeof p.memo !== 'string' || p.memo.length > 200) errors.push('memo must be a string of 200 characters or fewer')
      else memo = p.memo
    }
  }

  let feeLevel: CircleFeeLevel = 'MEDIUM'
  if (p.feeLevel !== undefined) {
    if (typeof p.feeLevel === 'string' && (CIRCLE_FEE_LEVELS as readonly string[]).includes(p.feeLevel)) {
      feeLevel = p.feeLevel as CircleFeeLevel
    } else {
      errors.push('feeLevel must be LOW, MEDIUM or HIGH')
    }
  }

  if (errors.length > 0 || !type || !blockchain || (!userId && !userToken)) return { value: null, errors }
  return {
    value: {
      type, userId, blockchain, feeLevel, accountType,
      ...(userToken ? { userToken } : {}),
      ...(walletId ? { walletId } : {}),
      ...(destinationAddress ? { destinationAddress } : {}),
      ...(amounts ? { amounts } : {}),
      ...(tokenId ? { tokenId } : {}),
      ...(tokenAddress ? { tokenAddress } : {}),
      ...(contractAddress ? { contractAddress } : {}),
      ...(abiFunctionSignature ? { abiFunctionSignature } : {}),
      ...(abiParameters ? { abiParameters } : {}),
      ...(typedData ? { typedData } : {}),
      ...(memo ? { memo } : {}),
    },
    errors: [],
  }
}

/** Map a validated challenge to the exact Circle endpoint + body (Circle
 *  docs above). The caller adds the Authorization + X-User-Token headers;
 *  this function never touches secrets. */
export function buildCircleChallengeRequest(
  value: CircleChallengeRequest,
  idempotencyKey: string,
): { path: string; body: Record<string, unknown> } {
  if (value.type === 'initialize') {
    return {
      path: '/v1/w3s/user/initialize',
      body: {
        idempotencyKey,
        accountType: value.accountType ?? 'EOA',
        blockchains: [value.blockchain],
      },
    }
  }
  if (value.type === 'createWallet') {
    return {
      path: '/v1/w3s/user/wallets',
      body: {
        idempotencyKey,
        accountType: value.accountType ?? 'EOA',
        blockchains: [value.blockchain],
        metadata: [{ name: 'Stelix' }],
      },
    }
  }
  if (value.type === 'transfer') {
    return {
      path: '/v1/w3s/user/transactions/transfer',
      body: {
        idempotencyKey,
        walletId: value.walletId,
        destinationAddress: value.destinationAddress,
        amounts: value.amounts,
        ...(value.tokenId ? { tokenId: value.tokenId } : {}),
        ...(value.tokenAddress ? { tokenAddress: value.tokenAddress } : {}),
        feeLevel: value.feeLevel,
      },
    }
  }
  if (value.type === 'signTypedData') {
    return {
      path: '/v1/w3s/user/sign/typedData',
      body: {
        idempotencyKey,
        walletId: value.walletId,
        data: value.typedData,
        ...(value.memo ? { memo: value.memo } : {}),
      },
    }
  }
  return {
    path: '/v1/w3s/user/transactions/contractExecution',
    body: {
      idempotencyKey,
      walletId: value.walletId,
      contractAddress: value.contractAddress,
      abiFunctionSignature: value.abiFunctionSignature,
      ...(value.abiParameters ? { abiParameters: value.abiParameters } : {}),
      feeLevel: value.feeLevel,
    },
  }
}

/**
 * The executeContract allowlist (pure — the Worker adds the D1 vault
 * lookup). An executeContract challenge is allowed when it is one of:
 * - a call ON a registered StelixVault (any function), or
 * - an ERC-20 approve ON Arc USDC whose spender is a registered vault
 *   or a GatewayWallet (the lock flow and the Gateway deposit flow
 *   both start with an approve — the token contract itself is never
 *   a vault, so the old vault-only check refused every approve), or
 * - a deposit / depositFor call ON a GatewayWallet (the Gateway
 *   deposit path; Arc only), or
 * - an initiateWithdrawal / withdraw call ON a GatewayWallet for Arc
 *   USDC (the Gateway withdrawal path — Task 2a, 2026-11-30; the
 *   token parameter MUST be Arc USDC, so a withdrawal can never be
 *   aimed at another token through this allowlist).
 * Everything else is refused: the guard never allows an arbitrary
 * contract call, an approve to an arbitrary spender, or a deposit on
 * any other contract. `vaultAddresses` are the registered vault
 * addresses from D1 (any casing).
 */
export function isAllowedCircleExecuteContract(
  value: Pick<CircleChallengeRequest, 'contractAddress' | 'abiFunctionSignature' | 'abiParameters'>,
  vaultAddresses: string[],
): boolean {
  const contract = (value.contractAddress ?? '').toLowerCase()
  if (!contract) return false
  const vaults = new Set(vaultAddresses.map((a) => a.toLowerCase()))
  if (vaults.has(contract)) return true
  const fn = (value.abiFunctionSignature ?? '').trim()
  const gateways = new Set(CIRCLE_GATEWAY_WALLETS.map((a) => a.toLowerCase()))
  if (gateways.has(contract) && (fn === 'deposit(address,uint256)' || fn === 'depositFor(address,address,uint256)')) {
    return true
  }
  if (gateways.has(contract) && (fn === 'initiateWithdrawal(address,uint256)' || fn === 'withdraw(address)')) {
    const token = Array.isArray(value.abiParameters) && typeof value.abiParameters[0] === 'string'
      ? (value.abiParameters[0] as string).toLowerCase()
      : ''
    if (token === ARC_USDC.toLowerCase()) return true
  }
  if (contract === ARC_USDC.toLowerCase() && fn === 'approve(address,uint256)') {
    const spender = Array.isArray(value.abiParameters) && typeof value.abiParameters[0] === 'string'
      ? (value.abiParameters[0] as string).toLowerCase()
      : ''
    if (spender && (vaults.has(spender) || gateways.has(spender))) return true
  }
  return false
}

/** Pull Circle's { code, message } out of an error body, honestly. Circle
 *  error bodies look like { code: 155106, message: "..." }. Never include
 *  request headers (the API key) in the result. */
export function parseCircleError(body: unknown, status: number): { code: number | string; message: string } {
  if (typeof body === 'object' && body !== null) {
    const b = body as { code?: unknown; message?: unknown }
    const message = typeof b.message === 'string' && b.message.trim() !== '' ? b.message : `Circle API returned HTTP ${status}.`
    const code = typeof b.code === 'number' || typeof b.code === 'string' ? b.code : status
    return { code, message }
  }
  return { code: status, message: `Circle API returned HTTP ${status}.` }
}
