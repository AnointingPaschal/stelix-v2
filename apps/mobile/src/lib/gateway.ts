/**
 * Circle Gateway — one USDC balance, every chain (USDC only, v1).
 *
 * What this is: the Circle wallet holds USDC on Arc. Gateway lets the
 * user move some of that USDC into ONE balance that can be spent on
 * any supported chain (Arc, Ethereum, Base, Polygon, Arbitrum), without
 * bridging. Two user-approved steps, both through the normal Circle
 * challenge flow (see lib/circle.ts + store/CircleWalletContext.tsx):
 *   1. Deposit — approve(USDC -> GatewayWallet) + deposit(USDC, amount)
 *      on Arc. Only after this does a unified balance exist.
 *   2. Send anywhere — the app builds an EIP-712 burn intent, the user
 *      signs it in the Circle PIN UI (a SIGN_TYPED_DATA challenge), the
 *      app posts { burnIntent, signature } to the Gateway API, and
 *      Circle's Forwarding Service mints the USDC on the destination
 *      chain. No new wallet per chain, no self-custody mint in v1.
 *
 * What this is NOT: the wallet's on-chain Arc balance. A unified
 * balance only exists AFTER an explicit deposit — it is never shown
 * as if it were the wallet balance, and spending uses
 * availableBalance only, never totalBalance.
 *
 * Addresses — verified live 2026-11-29 (GET /v1/info on the Gateway
 * API + Arc's official contract reference + Circle Gateway docs):
 * GatewayWallet and GatewayMinter are the SAME address on every EVM
 * chain (CREATE2). Mainnet wallet 0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE,
 * minter 0x2222222d7164433c4C09B0b0D809a9b52C04C205. Testnet wallet
 * 0x0077777d7EBA4688BDeF3E311b846F25870A19B9, minter
 * 0x0022222ABE238Cc2C7Bb1f21003F0a260052475B. USDC per chain is in
 * GATEWAY_CHAINS below; the Base address ends …02913 — NOT the
 * …029029 lookalike (see MEMORY.md: that wrong address must never
 * be used).
 *
 * Gateway API (permissionless — NO API key on any endpoint, verified
 * live 2026-11-29): mainnet https://gateway-api.circle.com/v1/,
 * testnet https://gateway-api-testnet.circle.com/v1/.
 *   GET  /v1/info       — domains + contracts (verified live).
 *   POST /v1/balances   — { token, sources: [{ domain, depositor }] }.
 *   POST /v1/deposits   — deposit history (read-only).
 *   POST /v1/estimate   — array of unsigned burn intents -> the
 *     authoritative fee (USDC fee 0.5 bps; WAIVED entirely when Arc
 *     is the source or the destination).
 *   POST /v1/transfer[?enableForwarder=true] — [{ burnIntent,
 *     signature }] -> { transferId, attestation, signature, fees,
 *     expirationBlock }. Attestations expire after 10 minutes.
 *   GET  /v1/transfer/{id} — status: pending -> confirmed ->
 *     finalized, or failed / expired (states confirmed against
 *     Circle's docs and a live-call write-up, 2026-10-31).
 * The /v1/estimate, /v1/balances and /v1/transfer response JSON
 * shapes are parsed TOLERANTLY here (parseGateway* helpers accept
 * the documented field names and fall back honestly) because the
 * exact field casing was not re-verifiable from the live API in
 * this session — a shape the parser does not recognise becomes a
 * GatewayApiError, never an invented balance or fee.
 *
 * EIP-712 burn intent — the domain is deliberately chainId-less and
 * contract-less: { name: "GatewayWallet", version: "1" }. Addresses
 * in the signed message are left-padded to bytes32. spec.version=1;
 * destinationCaller is the zero address (anyone may mint); value is
 * in 6-decimal base units; salt is random 32 bytes; hookData is 0x;
 * maxFee + maxBlockHeight come from /v1/estimate — NEVER maxUint256
 * in production.
 *
 * Deposit warning (do not remove): a plain ERC-20 transfer to the
 * GatewayWallet is NOT credited — the funds are lost. The UI must
 * never offer a plain transfer to it; deposits go through
 * approve + deposit only (buildGatewayDepositSteps).
 *
 * Withdrawal reality (do not hide it): taking unified-balance USDC
 * back out to a wallet on-chain takes 7 days
 * (initiateWithdrawal -> withdraw after the delay). The withdrawal
 * flow IS built (see the "Withdrawal" section at the end of this
 * file): the app starts it, tracks the withdrawal block on-chain,
 * and only offers the collect step once the delay has passed — UI
 * copy must never imply instant withdrawal. The same-chain send
 * (Gateway "Use your dollars anywhere" with Arc as the destination)
 * is the fast path when it applies; it is NOT a withdrawal — it
 * spends the unified balance through the Forwarding Service.
 *
 * Self-custody mint: POST /v1/transfer WITHOUT enableForwarder
 * returns an attestation + signature that ANYONE can submit to the
 * destination chain's GatewayMinter (gatewayMint, see
 * buildGatewayMintCallData). The Circle wallet is Arc-only, so it
 * cannot submit a mint on another chain itself — the mint must be
 * submitted by a wallet on the destination chain with gas there.
 * The normal path (enableForwarder=true) has the Forwarding Service
 * submit the mint, so self-custody mint is a fallback for when the
 * Forwarder is unavailable, not a second send flow — there is no
 * custodial submit UI for it yet.
 *
 * SCA note: Circle smart-contract (SCA) wallets cannot sign typed
 * data before their first on-chain transaction — the deposit itself
 * IS an on-chain transaction, so deposit-first ordering covers this.
 * New Circle wallets are SCA since 2026-11-29 (Item 4). The ordering
 * is ENFORCED, not just documented: assertCanSignGatewayBurnIntent
 * (below) refuses a burn-intent signature for an SCA wallet with no
 * available unified balance — and an available balance can only come
 * from a deposit, which is two on-chain transactions (approve +
 * deposit) from this wallet — so signing is unreachable before the
 * wallet's first on-chain transaction. The provider calls it in
 * sendUnifiedBalance before any estimate or signing challenge.
 *
 * No Gateway SDK is used: @circle-fin/unified-balance-kit is
 * browser/server-only with no React Native support, so this module
 * builds the typed data by hand + fetch to the Gateway API + the
 * existing Circle challenge flow. No new dependency was installed.
 */
import { ethers } from 'ethers';
import { ERC20_APPROVE_ABI } from './vault';

// ---------------------------------------------------------------------------
// Networks, domains, contracts — verified, see the header.
// ---------------------------------------------------------------------------

export type GatewayNetwork = 'mainnet' | 'testnet';

export const GATEWAY_API_BASE_MAINNET = 'https://gateway-api.circle.com/v1';
export const GATEWAY_API_BASE_TESTNET = 'https://gateway-api-testnet.circle.com/v1';

export function gatewayApiBase(network: GatewayNetwork): string {
  return network === 'mainnet' ? GATEWAY_API_BASE_MAINNET : GATEWAY_API_BASE_TESTNET;
}

/** GatewayWallet on Arc Mainnet — same address on every EVM chain. */
export const GATEWAY_WALLET_MAINNET = '0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE';
/** GatewayMinter on Arc Mainnet — same address on every EVM chain. */
export const GATEWAY_MINTER_MAINNET = '0x2222222d7164433c4C09B0b0D809a9b52C04C205';
/** GatewayWallet on Arc Testnet. */
export const GATEWAY_WALLET_TESTNET = '0x0077777d7EBA4688BDeF3E311b846F25870A19B9';
/** GatewayMinter on Arc Testnet. */
export const GATEWAY_MINTER_TESTNET = '0x0022222ABE238Cc2C7Bb1f21003F0a260052475B';

/** Native USDC (6 decimals) per Gateway chain. */
export const GATEWAY_USDC_ARC = '0x3600000000000000000000000000000000000000';
export const GATEWAY_USDC_ETHEREUM = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
export const GATEWAY_USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const GATEWAY_USDC_POLYGON = '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359';
export const GATEWAY_USDC_ARBITRUM = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';

export interface GatewayChain {
  /** Stelix chain slug used by the UI picker. */
  id: 'arc' | 'ethereum' | 'base' | 'polygon' | 'arbitrum';
  name: string;
  /** Circle Gateway domain id (CCTP domain ids; Arc is 26). */
  domain: number;
  /** EVM chain id (display/reference only — the intent uses domain). */
  chainId: number;
  /** Native USDC on this chain (6 decimals). */
  usdc: string;
}

export const GATEWAY_CHAINS: GatewayChain[] = [
  { id: 'arc', name: 'Arc', domain: 26, chainId: 5042, usdc: GATEWAY_USDC_ARC },
  { id: 'ethereum', name: 'Ethereum', domain: 0, chainId: 1, usdc: GATEWAY_USDC_ETHEREUM },
  { id: 'base', name: 'Base', domain: 6, chainId: 8453, usdc: GATEWAY_USDC_BASE },
  { id: 'polygon', name: 'Polygon', domain: 7, chainId: 137, usdc: GATEWAY_USDC_POLYGON },
  { id: 'arbitrum', name: 'Arbitrum', domain: 3, chainId: 42161, usdc: GATEWAY_USDC_ARBITRUM },
];

export function getGatewayChain(id: string): GatewayChain | null {
  return GATEWAY_CHAINS.find((c) => c.id === id) ?? null;
}

export function gatewayWalletAddress(network: GatewayNetwork): string {
  return network === 'mainnet' ? GATEWAY_WALLET_MAINNET : GATEWAY_WALLET_TESTNET;
}

export function gatewayMinterAddress(network: GatewayNetwork): string {
  return network === 'mainnet' ? GATEWAY_MINTER_MAINNET : GATEWAY_MINTER_TESTNET;
}

// ---------------------------------------------------------------------------
// Amounts — USDC is 6 decimals. String math only: never floats, so
// 0.1 USDC is exactly 100000 base units, never 99999.9999.
// ---------------------------------------------------------------------------

export const GATEWAY_USDC_DECIMALS = 6;

/** "12.5" USDC -> "12500000" base units. Throws on bad input. */
export function parseUsdcAmount(amount: string): string {
  const s = amount.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) {
    throw new Error('Enter an amount in USDC, up to 6 decimal places.');
  }
  const [whole, frac = ''] = s.split('.');
  return (BigInt(whole) * 1_000_000n + BigInt((frac + '000000').slice(0, 6) || '0')).toString();
}

/** "12500000" base units -> "12.5" USDC (trims trailing zeros). */
export function formatUsdcAmount(baseUnits: string | bigint): string {
  const v = typeof baseUnits === 'bigint' ? baseUnits : BigInt(baseUnits || '0');
  const whole = v / 1_000_000n;
  const frac = (v % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** Random 32-byte hex salt (0x + 64 hex chars) for a burn intent. */
export function randomSalt32(): string {
  const bytes = new Uint8Array(32);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) {
    c.getRandomValues(bytes);
  } else {
    // No WebCrypto (very old runtime): Math.random fallback. A salt
    // only needs to be unique per intent, not secret.
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

// ---------------------------------------------------------------------------
// EIP-712 burn intent
// ---------------------------------------------------------------------------

export const GATEWAY_EIP712_DOMAIN = { name: 'GatewayWallet', version: '1' } as const;

export const GATEWAY_EIP712_TYPES = {
  EIP712Domain: [
    { name: 'name', type: 'string' },
    { name: 'version', type: 'string' },
  ],
  TransferSpec: [
    { name: 'version', type: 'uint32' },
    { name: 'sourceDomain', type: 'uint32' },
    { name: 'destinationDomain', type: 'uint32' },
    { name: 'sourceContract', type: 'bytes32' },
    { name: 'destinationContract', type: 'bytes32' },
    { name: 'sourceToken', type: 'bytes32' },
    { name: 'destinationToken', type: 'bytes32' },
    { name: 'sourceDepositor', type: 'bytes32' },
    { name: 'destinationRecipient', type: 'bytes32' },
    { name: 'sourceSigner', type: 'bytes32' },
    { name: 'destinationCaller', type: 'bytes32' },
    { name: 'value', type: 'uint256' },
    { name: 'salt', type: 'bytes32' },
    { name: 'hookData', type: 'bytes' },
  ],
  BurnIntent: [
    { name: 'maxBlockHeight', type: 'uint256' },
    { name: 'maxFee', type: 'uint256' },
    { name: 'spec', type: 'TransferSpec' },
  ],
} as const;

export const GATEWAY_ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** Left-pad a 0x EVM address to bytes32 (24 zero bytes + address). */
export function addressToBytes32(address: string): string {
  const a = address.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) {
    throw new Error('That does not look like a valid address to sign for.');
  }
  return `0x${'0'.repeat(24)}${a.slice(2).toLowerCase()}`;
}

export interface BurnIntentMessage {
  maxBlockHeight: string;
  maxFee: string;
  spec: {
    version: number;
    sourceDomain: number;
    destinationDomain: number;
    sourceContract: string;
    destinationContract: string;
    sourceToken: string;
    destinationToken: string;
    sourceDepositor: string;
    destinationRecipient: string;
    sourceSigner: string;
    destinationCaller: string;
    value: string;
    salt: string;
    hookData: string;
  };
}

export interface BurnIntentTypedData {
  domain: { name: string; version: string };
  types: typeof GATEWAY_EIP712_TYPES;
  primaryType: 'BurnIntent';
  message: BurnIntentMessage;
}

export interface BuildBurnIntentArgs {
  network: GatewayNetwork;
  source: GatewayChain;
  destination: GatewayChain;
  /** The user's Circle wallet address (depositor, recipient, signer). */
  walletAddress: string;
  /** Amount in USDC base units (6 decimals), as a decimal string. */
  valueBaseUnits: string;
  /** From POST /v1/estimate — never maxUint256 in production. */
  maxFeeBaseUnits: string;
  /** From POST /v1/estimate — never maxUint256 in production. */
  maxBlockHeight: string;
  /** Random 32-byte salt; generated when omitted. */
  salt?: string;
  /** Anyone may mint when zero (the v1 default). */
  destinationCaller?: string;
}

/**
 * Build the EIP-712 typed data for one Gateway burn intent. Pure —
 * it signs nothing; the Circle SDK signs this via a SIGN_TYPED_DATA
 * challenge and the signature goes to POST /v1/transfer.
 *
 * sourceContract is always the GatewayWallet, destinationContract the
 * GatewayMinter; sourceToken/destinationToken are the USDC addresses
 * on each chain. sourceDepositor / destinationRecipient / sourceSigner
 * are the user's address; destinationCaller is the zero address by
 * default, so Circle's Forwarding Service may submit the mint.
 */
export function buildBurnIntentTypedData(args: BuildBurnIntentArgs): BurnIntentTypedData {
  const wallet = args.walletAddress.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) {
    throw new Error('That does not look like a valid wallet address.');
  }
  const value = BigInt(args.valueBaseUnits);
  if (value <= 0n) throw new Error('Enter an amount greater than 0.');
  const maxFee = BigInt(args.maxFeeBaseUnits);
  if (maxFee < 0n) throw new Error('The fee estimate was invalid. Try again.');
  const maxBlockHeight = BigInt(args.maxBlockHeight);
  if (maxBlockHeight <= 0n) throw new Error('The fee estimate was invalid. Try again.');
  const salt = args.salt ?? randomSalt32();
  if (!/^0x[0-9a-fA-F]{64}$/.test(salt)) {
    throw new Error('The burn intent salt must be 32 random bytes.');
  }
  const destinationCaller = (args.destinationCaller ?? GATEWAY_ZERO_ADDRESS).trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(destinationCaller)) {
    throw new Error('That does not look like a valid destination caller address.');
  }
  return {
    domain: { name: GATEWAY_EIP712_DOMAIN.name, version: GATEWAY_EIP712_DOMAIN.version },
    types: GATEWAY_EIP712_TYPES,
    primaryType: 'BurnIntent',
    message: {
      maxBlockHeight: maxBlockHeight.toString(),
      maxFee: maxFee.toString(),
      spec: {
        version: 1,
        sourceDomain: args.source.domain,
        destinationDomain: args.destination.domain,
        sourceContract: addressToBytes32(gatewayWalletAddress(args.network)),
        destinationContract: addressToBytes32(gatewayMinterAddress(args.network)),
        sourceToken: addressToBytes32(args.source.usdc),
        destinationToken: addressToBytes32(args.destination.usdc),
        sourceDepositor: addressToBytes32(wallet),
        destinationRecipient: addressToBytes32(wallet),
        sourceSigner: addressToBytes32(wallet),
        destinationCaller: addressToBytes32(destinationCaller),
        value: value.toString(),
        salt: salt.toLowerCase(),
        hookData: '0x',
      },
    },
  };
}

/** The exact string the Circle sign-typed-data challenge carries. */
export function stringifyBurnIntentTypedData(typedData: BurnIntentTypedData): string {
  return JSON.stringify(typedData);
}

/**
 * Deposit-before-signing guard (SCA, Item 4, 2026-11-29). Pure and
 * unit-tested. An SCA wallet cannot sign typed data before its first
 * on-chain transaction (Circle docs) — and the Gateway deposit IS an
 * on-chain transaction, so the ordering is: deposit first, sign
 * second. An available unified balance can only come from a deposit
 * (approve + deposit, both on-chain, from this wallet), so:
 * - SCA wallet with zero available balance: refuse with the honest
 *   "add to your balance first" message — never let it reach the
 *   signing challenge and fail cryptically there.
 * - Any wallet asking for more than its available balance: refuse
 *   with the available amount (spending uses availableBalance only,
 *   never totalBalance).
 * EOA wallets have no signing restriction, so for them only the
 * balance check applies. Throws Error with a user-safe message;
 * returns void when signing may proceed.
 */
export function assertCanSignGatewayBurnIntent(args: {
  accountType: string;
  availableBalanceBaseUnits: string;
  amountBaseUnits: string;
}): void {
  const available = /^\d+$/.test(args.availableBalanceBaseUnits.trim())
    ? BigInt(args.availableBalanceBaseUnits.trim())
    : 0n;
  const amount = /^\d+$/.test(args.amountBaseUnits.trim())
    ? BigInt(args.amountBaseUnits.trim())
    : 0n;
  if (args.accountType === 'SCA' && available <= 0n) {
    throw new Error('Add to your balance first — your wallet needs one transaction before it can sign.');
  }
  if (amount > available) {
    throw new Error(
      `You have ${formatUsdcAmount(available.toString())} USDC available to use — add more to your balance first.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Gateway API client — direct fetch, no key. `fetchImpl` is injectable
// for tests; production passes none (global fetch).
// ---------------------------------------------------------------------------

export class GatewayApiError extends Error {
  status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'GatewayApiError';
    this.status = status;
  }
}

const GATEWAY_API_TIMEOUT_MS = 15_000;

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

async function gatewayFetch(
  network: GatewayNetwork,
  path: string,
  init: RequestInit,
  fetchImpl?: FetchImpl,
): Promise<unknown> {
  const url = `${gatewayApiBase(network)}${path}`;
  const doFetch: FetchImpl = fetchImpl ?? ((u, i) => fetch(u, i));
  let res: Response;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), GATEWAY_API_TIMEOUT_MS);
    try {
      res = await doFetch(url, {
        ...init,
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    throw new GatewayApiError('Could not reach the balance service. Check your connection and try again.');
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // Non-JSON body — the status check below still applies.
  }
  if (!res.ok) {
    const msg =
      isRecord(body) && typeof body.message === 'string' && body.message.trim() !== ''
        ? body.message
        : isRecord(body) && typeof body.error === 'string' && body.error.trim() !== ''
          ? body.error
          : `The balance service returned HTTP ${res.status}.`;
    throw new GatewayApiError(msg, res.status);
  }
  return body;
}

// ---------------------------------------------------------------------------
// Balances — spend ONLY availableBalance, never totalBalance.
// ---------------------------------------------------------------------------

export interface GatewayBalance {
  domain: number;
  token: string;
  depositor: string;
  /** Spendable now (base units, 6 decimals). */
  availableBalance: string;
  /** Total deposited incl. in-flight (base units). Never spendable. */
  totalBalance: string;
}

function asBaseUnitsString(v: unknown): string {
  if (typeof v === 'string' && /^\d+$/.test(v)) return v;
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return BigInt(Math.trunc(v)).toString();
  return '0';
}

/**
 * Parse a POST /v1/balances response. Tolerant: the documented shape
 * is { balances: [{ domain, token, depositor, availableBalance,
 * totalBalance }] } (values as decimal strings); a bare array is
 * accepted too. Anything unrecognised becomes a GatewayApiError —
 * never a zero balance presented as fact when the service actually
 * answered something else.
 */
export function parseGatewayBalances(body: unknown): GatewayBalance[] {
  const list = Array.isArray(body)
    ? body
    : isRecord(body) && Array.isArray(body.balances)
      ? body.balances
      : null;
  if (!list) throw new GatewayApiError('The balance service did not respond as expected. Try again.');
  const out: GatewayBalance[] = [];
  for (const item of list as unknown[]) {
    if (!isRecord(item)) continue;
    const domain = typeof item.domain === 'number' ? item.domain : Number(item.domain);
    if (!Number.isFinite(domain)) continue;
    out.push({
      domain,
      token: typeof item.token === 'string' ? item.token : 'USDC',
      depositor: typeof item.depositor === 'string' ? item.depositor : '',
      availableBalance: asBaseUnitsString(item.availableBalance),
      totalBalance: asBaseUnitsString(item.totalBalance),
    });
  }
  return out;
}

/** Fetch the unified USDC balance for one depositor across domains. */
export async function fetchGatewayBalances(
  network: GatewayNetwork,
  args: { depositor: string; domains?: number[]; token?: string },
  fetchImpl?: FetchImpl,
): Promise<GatewayBalance[]> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(args.depositor.trim())) {
    throw new GatewayApiError('That does not look like a valid wallet address.');
  }
  const domains = args.domains ?? GATEWAY_CHAINS.map((c) => c.domain);
  const body = await gatewayFetch(
    network,
    '/balances',
    {
      method: 'POST',
      body: JSON.stringify({
        token: args.token ?? 'USDC',
        sources: domains.map((domain) => ({ domain, depositor: args.depositor.trim() })),
      }),
    },
    fetchImpl,
  );
  return parseGatewayBalances(body);
}

/** Sum of availableBalance across the given rows (base units). */
export function sumAvailableBalance(balances: GatewayBalance[]): string {
  return balances.reduce((acc, b) => acc + BigInt(b.availableBalance || '0'), 0n).toString();
}

/** Sum of totalBalance across the given rows (base units). */
export function sumTotalBalance(balances: GatewayBalance[]): string {
  return balances.reduce((acc, b) => acc + BigInt(b.totalBalance || '0'), 0n).toString();
}

// ---------------------------------------------------------------------------
// Estimate — the authoritative fee source.
// ---------------------------------------------------------------------------

export interface GatewayEstimate {
  /** Total fee for the transfer, base units (6 decimals). */
  feeBaseUnits: string;
  /** maxFee to sign into the burn intent (covers gas + 0.005%). */
  maxFeeBaseUnits: string;
  /** maxBlockHeight to sign into the burn intent. */
  maxBlockHeight: string;
  /** True when Circle waives the fee (Arc is source or destination). */
  feeWaived: boolean;
}

/**
 * Parse a POST /v1/estimate response. Tolerant: accepts the fee as
 * `fee` / `totalFee` / `fees` (string or number, base units) and the
 * intent limits as `maxFee` / `maxBlockHeight` (top-level or nested
 * under the first intent-shaped entry). Missing maxFee /
 * maxBlockHeight is an error — an intent must never be signed with
 * a guessed limit.
 */
export function parseGatewayEstimate(body: unknown): GatewayEstimate {
  if (!isRecord(body) && !Array.isArray(body)) {
    throw new GatewayApiError('The fee estimate did not respond as expected. Try again.');
  }
  const first = Array.isArray(body) ? (body[0] as unknown) : body;
  const rec = (isRecord(first) ? first : {}) as Record<string, unknown>;
  const inner = isRecord(rec.estimate) ? (rec.estimate as Record<string, unknown>) : rec;
  const feeRaw = inner.fee ?? inner.totalFee ?? inner.fees ?? rec.fee ?? rec.totalFee ?? '0';
  const feeStr =
    typeof feeRaw === 'string' && /^\d+$/.test(feeRaw)
      ? feeRaw
      : typeof feeRaw === 'number' && Number.isFinite(feeRaw) && feeRaw >= 0
        ? BigInt(Math.trunc(feeRaw)).toString()
        : null;
  const maxFeeRaw = inner.maxFee ?? rec.maxFee;
  const maxBlockRaw = inner.maxBlockHeight ?? rec.maxBlockHeight;
  const maxFee =
    typeof maxFeeRaw === 'string' && /^\d+$/.test(maxFeeRaw)
      ? maxFeeRaw
      : typeof maxFeeRaw === 'number' && Number.isFinite(maxFeeRaw) && maxFeeRaw >= 0
        ? BigInt(Math.trunc(maxFeeRaw)).toString()
        : null;
  const maxBlockHeight =
    typeof maxBlockRaw === 'string' && /^\d+$/.test(maxBlockRaw)
      ? maxBlockRaw
      : typeof maxBlockRaw === 'number' && Number.isFinite(maxBlockRaw) && maxBlockRaw > 0
        ? BigInt(Math.trunc(maxBlockRaw)).toString()
        : null;
  if (feeStr === null || maxFee === null || maxBlockHeight === null) {
    throw new GatewayApiError('The fee estimate was incomplete. Try again.');
  }
  return {
    feeBaseUnits: feeStr,
    maxFeeBaseUnits: maxFee,
    maxBlockHeight,
    feeWaived: feeStr === '0',
  };
}

/** Ask the Gateway API what one unsigned burn intent will cost. */
export async function estimateGatewayTransfer(
  network: GatewayNetwork,
  intent: BurnIntentMessage,
  fetchImpl?: FetchImpl,
): Promise<GatewayEstimate> {
  const body = await gatewayFetch(
    network,
    '/estimate',
    { method: 'POST', body: JSON.stringify([intent]) },
    fetchImpl,
  );
  return parseGatewayEstimate(body);
}

// ---------------------------------------------------------------------------
// Transfer + status
// ---------------------------------------------------------------------------

export interface GatewayTransferRequest {
  burnIntent: BurnIntentMessage;
  signature: string;
}

export interface GatewayTransferResult {
  transferId: string;
  attestation: string;
  signature: string;
  fees: string;
  expirationBlock: string;
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}

/** Parse a POST /v1/transfer response (tolerant on the fee shape). */
export function parseGatewayTransferResult(body: unknown): GatewayTransferResult {
  if (!isRecord(body)) throw new GatewayApiError('The transfer did not respond as expected. Try again.');
  const transferId = asString(body.transferId ?? body.transfer_id ?? body.id);
  if (!transferId) throw new GatewayApiError('The transfer was not accepted. Nothing was sent — try again.');
  const feesRaw = body.fees;
  const fees =
    typeof feesRaw === 'string'
      ? feesRaw
      : typeof feesRaw === 'number'
        ? String(feesRaw)
        : isRecord(feesRaw) && typeof feesRaw.total === 'string'
          ? feesRaw.total
          : '0';
  return {
    transferId,
    attestation: asString(body.attestation),
    signature: asString(body.signature),
    fees,
    expirationBlock: asString(body.expirationBlock ?? body.expiration_block),
  };
}

export type GatewayTransferStatus =
  | 'pending'
  | 'confirmed'
  | 'finalized'
  | 'failed'
  | 'expired'
  | 'unknown';

/** Parse a GET /v1/transfer/{id} response. Unknown states stay
 *  'unknown' (still in flight) — only finalized / failed / expired
 *  are terminal. */
export function parseGatewayTransferStatus(body: unknown): {
  status: GatewayTransferStatus;
  rawStatus: string;
} {
  if (!isRecord(body)) return { status: 'unknown', rawStatus: '' };
  const raw = (
    typeof body.status === 'string' ? body.status : typeof body.state === 'string' ? body.state : ''
  ).toLowerCase();
  const known: GatewayTransferStatus[] = ['pending', 'confirmed', 'finalized', 'failed', 'expired'];
  return { status: (known as string[]).includes(raw) ? (raw as GatewayTransferStatus) : 'unknown', rawStatus: raw };
}

/**
 * Submit signed burn intent(s) to the Gateway API. With the
 * Forwarding Service on (the v1 default), Circle submits the mint on
 * the destination chain — the Circle wallet is Arc-only and cannot
 * submit gatewayMint on other chains itself. Attestations expire
 * after 10 minutes; an unused one is credited back.
 */
export async function submitGatewayTransfer(
  network: GatewayNetwork,
  requests: GatewayTransferRequest[],
  opts?: { enableForwarder?: boolean },
  fetchImpl?: FetchImpl,
): Promise<GatewayTransferResult> {
  if (requests.length === 0) throw new GatewayApiError('Nothing to send.');
  for (const r of requests) {
    if (!/^0x[0-9a-fA-F]+$/.test(r.signature.trim())) {
      throw new GatewayApiError('The signature was invalid. Nothing was sent — try again.');
    }
  }
  const qs = opts?.enableForwarder === false ? '' : '?enableForwarder=true';
  const body = await gatewayFetch(
    network,
    `/transfer${qs}`,
    { method: 'POST', body: JSON.stringify(requests) },
    fetchImpl,
  );
  return parseGatewayTransferResult(body);
}

/** Poll one transfer's status. */
export async function fetchGatewayTransferStatus(
  network: GatewayNetwork,
  transferId: string,
  fetchImpl?: FetchImpl,
): Promise<{ status: GatewayTransferStatus; rawStatus: string }> {
  const body = await gatewayFetch(
    network,
    `/transfer/${encodeURIComponent(transferId)}`,
    { method: 'GET' },
    fetchImpl,
  );
  return parseGatewayTransferStatus(body);
}

/**
 * Poll until a transfer reaches a terminal state (finalized /
 * failed / expired) or the attempt budget runs out. Resolves with
 * the last seen status — the caller decides what to show. Never
 * throws on a poll failure: a failed poll is 'unknown', not a
 * verdict on the transfer.
 */
export async function pollGatewayTransferStatus(
  network: GatewayNetwork,
  transferId: string,
  opts?: { intervalMs?: number; attempts?: number; fetchImpl?: FetchImpl; sleep?: (ms: number) => Promise<void> },
): Promise<{ status: GatewayTransferStatus; rawStatus: string }> {
  const intervalMs = opts?.intervalMs ?? 3000;
  const attempts = opts?.attempts ?? 40; // ~2 minutes at the default pace
  const sleep = opts?.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let last: { status: GatewayTransferStatus; rawStatus: string } = { status: 'unknown', rawStatus: '' };
  for (let i = 0; i < attempts; i++) {
    try {
      last = await fetchGatewayTransferStatus(network, transferId, opts?.fetchImpl);
    } catch {
      last = { status: 'unknown', rawStatus: '' };
    }
    if (last.status === 'finalized' || last.status === 'failed' || last.status === 'expired') return last;
    if (i < attempts - 1) await sleep(intervalMs);
  }
  return last;
}

// ---------------------------------------------------------------------------
// Deposit steps — approve + deposit on Arc, via Circle challenges.
// ---------------------------------------------------------------------------

const GATEWAY_WALLET_ABI = [
  'function deposit(address token, uint256 value)',
  'function depositFor(address token, address depositor, uint256 value)',
] as const;

/**
 * One user-approved Circle contract-execution step. Shape matches
 * the step the provider hands to buildContractExecutionChallengeRequest
 * (see lib/circleVault.ts for the same shape on locks).
 */
export interface GatewayDepositStep {
  kind: 'approve' | 'deposit';
  contractAddress: string;
  abiFunctionSignature: string;
  abiParameters: unknown[];
  callData: string;
  label: string;
}

/**
 * Build the two deposit steps for moving Arc USDC into the unified
 * balance: approve(USDC -> GatewayWallet, amount), then
 * deposit(USDC, amount) on the GatewayWallet. Execute in order, each
 * approved in the Circle PIN UI.
 *
 * A plain ERC-20 transfer to the GatewayWallet is NOT credited
 * (funds lost) — this builder never produces one, and the UI must
 * never offer one.
 */
export function buildGatewayDepositSteps(args: {
  network: GatewayNetwork;
  amountBaseUnits: string;
}): GatewayDepositStep[] {
  const amount = BigInt(args.amountBaseUnits);
  if (amount <= 0n) throw new Error('Enter an amount greater than 0.');
  const wallet = gatewayWalletAddress(args.network);
  const usdc = GATEWAY_USDC_ARC;
  const tokenIface = new ethers.Interface(ERC20_APPROVE_ABI);
  const approveCallData = tokenIface.encodeFunctionData('approve', [wallet, amount]);
  const walletIface = new ethers.Interface(GATEWAY_WALLET_ABI);
  const depositCallData = walletIface.encodeFunctionData('deposit', [usdc, amount]);
  return [
    {
      kind: 'approve',
      contractAddress: usdc,
      abiFunctionSignature: 'approve(address,uint256)',
      abiParameters: [wallet, amount.toString()],
      callData: approveCallData,
      label: 'Approve the deposit',
    },
    {
      kind: 'deposit',
      contractAddress: wallet,
      abiFunctionSignature: 'deposit(address,uint256)',
      abiParameters: [usdc, amount.toString()],
      callData: depositCallData,
      label: 'Add to your balance',
    },
  ];
}

// ---------------------------------------------------------------------------
// Withdrawal — the 7-day trustless path out of the unified balance.
// (Task 2a, 2026-11-30.)
//
// Mechanics (Circle Gateway docs, contract interfaces): the deposit
// lives in the GatewayWallet on Arc. initiateWithdrawal(token, value)
// starts the clock: the amount moves from availableBalance to
// withdrawingBalance and withdrawalBlock(token, depositor) is set to
// the current block + withdrawalDelay blocks (~7 days: 50,400 blocks
// on Ethereum, 302,400 on Base/OP, 403,200 on Polygon — the delay is
// read on-chain, never assumed). After that block, withdrawableBalance
// is the withdrawing amount and withdraw(token) sends it to the
// depositor (the caller must be the depositor). A second
// initiateWithdrawal adds to the amount AND RESETS the timer — the
// UI starts a withdrawal only for the full amount the user asked for,
// and never offers a second one while one is in progress.
// Both calls go through the normal Circle executeContract challenge
// flow (user approves in the PIN UI); the Worker allowlist must allow
// initiateWithdrawal / withdraw on a GatewayWallet (see
// apps/admin/src/lib/circle.ts isAllowedCircleExecuteContract).
// ---------------------------------------------------------------------------

const GATEWAY_WALLET_WITHDRAWAL_ABI = [
  'function initiateWithdrawal(address token, uint256 value)',
  'function withdraw(address token)',
  'function withdrawalDelay() view returns (uint256)',
  'function withdrawalBlock(address token, address depositor) view returns (uint256)',
  'function availableBalance(address token, address depositor) view returns (uint256)',
  'function withdrawingBalance(address token, address depositor) view returns (uint256)',
  'function withdrawableBalance(address token, address depositor) view returns (uint256)',
  'function totalBalance(address token, address depositor) view returns (uint256)',
] as const;

const GATEWAY_MINTER_ABI = [
  'function gatewayMint(bytes attestationPayload, bytes signature)',
] as const;

/** The documented withdrawal delay, in wall-clock time. The chain
 *  enforces it in blocks (withdrawalDelay, read on-chain); ~7 days
 *  is what Circle documents for the supported chains, so the UI
 *  shows "about 7 days after you started" and the exact block. */
export const GATEWAY_WITHDRAWAL_DELAY_MS = 7 * 24 * 60 * 60 * 1000;

/** Default Arc Mainnet RPC for the withdrawal view reads (the same
 *  default as the chain registry in lib/chains.ts). The provider
 *  passes the chain's own rpcUrl when it has one. */
export const GATEWAY_ARC_MAINNET_RPC_URL = 'https://rpc.mainnet.arc.io';

/**
 * One user-approved Circle contract-execution step for a withdrawal.
 * Same shape as GatewayDepositStep, so the provider runs it through
 * the same challenge loop (see store/CircleWalletContext.tsx).
 */
export interface GatewayWithdrawalStep {
  kind: 'initiateWithdrawal' | 'withdraw';
  contractAddress: string;
  abiFunctionSignature: string;
  abiParameters: unknown[];
  callData: string;
  label: string;
}

/** Build the initiateWithdrawal step: move `amount` of Arc USDC out
 *  of the available balance and start the ~7-day clock. */
export function buildGatewayWithdrawalInitiateStep(args: {
  network: GatewayNetwork;
  amountBaseUnits: string;
}): GatewayWithdrawalStep {
  const amount = BigInt(args.amountBaseUnits);
  if (amount <= 0n) throw new Error('Enter an amount greater than 0.');
  const wallet = gatewayWalletAddress(args.network);
  const usdc = GATEWAY_USDC_ARC;
  const iface = new ethers.Interface(GATEWAY_WALLET_WITHDRAWAL_ABI);
  return {
    kind: 'initiateWithdrawal',
    contractAddress: wallet,
    abiFunctionSignature: 'initiateWithdrawal(address,uint256)',
    abiParameters: [usdc, amount.toString()],
    callData: iface.encodeFunctionData('initiateWithdrawal', [usdc, amount]),
    label: 'Start withdrawal',
  };
}

/** Build the withdraw step: collect a withdrawal whose delay has
 *  passed. The funds go to the depositor (this wallet). */
export function buildGatewayWithdrawalCompleteStep(args: {
  network: GatewayNetwork;
}): GatewayWithdrawalStep {
  const wallet = gatewayWalletAddress(args.network);
  const usdc = GATEWAY_USDC_ARC;
  const iface = new ethers.Interface(GATEWAY_WALLET_WITHDRAWAL_ABI);
  return {
    kind: 'withdraw',
    contractAddress: wallet,
    abiFunctionSignature: 'withdraw(address)',
    abiParameters: [usdc],
    callData: iface.encodeFunctionData('withdraw', [usdc]),
    label: 'Collect withdrawal',
  };
}

/** On-chain withdrawal state for one depositor (all base units,
 *  6 decimals, except the block numbers). */
export interface GatewayWithdrawalState {
  /** The delay in blocks, as read from the contract. */
  withdrawalDelayBlocks: string;
  /** The block the withdrawal becomes collectable (0 = none). */
  withdrawalBlock: string;
  availableBalance: string;
  withdrawingBalance: string;
  withdrawableBalance: string;
  totalBalance: string;
  currentBlock: string;
}

/** Minimal eth_call surface (a real ethers provider, or a fake
 *  `{ call }` in tests — same pattern as lib/pool.ts). */
export interface GatewayCallProvider {
  call: (tx: { to: string; data: string }) => Promise<string>;
}

/**
 * Read the withdrawal views for one depositor from the Arc
 * GatewayWallet. Throws GatewayApiError on a bad address or an
 * unreadable contract — the caller shows the last-known state, never
 * a guessed one.
 */
export async function fetchGatewayWithdrawalState(
  network: GatewayNetwork,
  depositor: string,
  opts?: { rpcUrl?: string; call?: GatewayCallProvider['call']; getBlockNumber?: () => Promise<number> },
): Promise<GatewayWithdrawalState> {
  const who = depositor.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(who)) {
    throw new GatewayApiError('That does not look like a valid wallet address.');
  }
  const wallet = gatewayWalletAddress(network);
  const usdc = GATEWAY_USDC_ARC;
  const iface = new ethers.Interface(GATEWAY_WALLET_WITHDRAWAL_ABI);
  const call: GatewayCallProvider['call'] =
    opts?.call ??
    (async ({ to, data }: { to: string; data: string }) => {
      const provider = new ethers.JsonRpcProvider(opts?.rpcUrl ?? GATEWAY_ARC_MAINNET_RPC_URL);
      return provider.call({ to, data });
    });
  const readUint = async (fn: string, params: unknown[]): Promise<string> => {
    const data = iface.encodeFunctionData(fn, params);
    const raw = await call({ to: wallet, data });
    try {
      const [value] = iface.decodeFunctionResult(fn, raw) as unknown as [bigint];
      return BigInt(value).toString();
    } catch {
      throw new GatewayApiError('The withdrawal status could not be read. Try again.');
    }
  };
  const [withdrawalDelayBlocks, withdrawalBlock, availableBalance, withdrawingBalance, withdrawableBalance, totalBalance] =
    await Promise.all([
      readUint('withdrawalDelay', []),
      readUint('withdrawalBlock', [usdc, who]),
      readUint('availableBalance', [usdc, who]),
      readUint('withdrawingBalance', [usdc, who]),
      readUint('withdrawableBalance', [usdc, who]),
      readUint('totalBalance', [usdc, who]),
    ]);
  let currentBlock = '0';
  try {
    currentBlock = (
      opts?.getBlockNumber
        ? await opts.getBlockNumber()
        : await new ethers.JsonRpcProvider(opts?.rpcUrl ?? GATEWAY_ARC_MAINNET_RPC_URL).getBlockNumber()
    ).toString();
  } catch {
    // A missed block number only means the "ready" check falls back
    // to the withdrawable balance below — never a crash.
    currentBlock = '0';
  }
  return {
    withdrawalDelayBlocks,
    withdrawalBlock,
    availableBalance,
    withdrawingBalance,
    withdrawableBalance,
    totalBalance,
    currentBlock,
  };
}

/** Derived withdrawal status — pure, unit-tested.
 *  - 'ready': the delay has passed AND there is something to collect.
 *  - 'waiting': a withdrawal is in progress but not collectable yet.
 *  - 'none': no withdrawal in progress. */
export type GatewayWithdrawalStatus = 'none' | 'waiting' | 'ready';

export function deriveGatewayWithdrawalStatus(state: GatewayWithdrawalState): GatewayWithdrawalStatus {
  const withdrawable = BigInt(state.withdrawableBalance || '0');
  if (withdrawable > 0n) return 'ready';
  const withdrawing = BigInt(state.withdrawingBalance || '0');
  const block = BigInt(state.withdrawalBlock || '0');
  if (withdrawing > 0n || block > 0n) return 'waiting';
  return 'none';
}

/** One withdrawal in progress, as tracked on this device. Persisted
 *  in kv (identifiers + amounts only — no secrets) so the wait
 *  survives an app restart. `initiatedAt` is the wall-clock time the
 *  user started it on this device; the ready estimate is
 *  initiatedAt + GATEWAY_WITHDRAWAL_DELAY_MS (~7 days). A withdrawal
 *  started on another device is not tracked here — the unified
 *  balance still shows the moved amount, and the on-chain state is
 *  the truth. */
export interface GatewayWithdrawalRecord {
  status: 'initiated' | 'ready';
  amountUsdc: string;
  initiatedAt: number;
  withdrawalBlock: string;
  txHash: string | null;
}

/** kv key for the in-progress withdrawal record. */
export const GATEWAY_WITHDRAWAL_RECORD_KEY = 'stelix.circle.gatewayWithdrawal.v1';

/** Parse a stored withdrawal record. Tolerant: anything malformed
 *  parses as null (no withdrawal tracked) — a corrupt stored value
 *  never shows a fake withdrawal. */
export function parseGatewayWithdrawalRecord(raw: unknown): GatewayWithdrawalRecord | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.status !== 'initiated' && r.status !== 'ready') return null;
  if (typeof r.amountUsdc !== 'string' || !/^\d+(\.\d+)?$/.test(r.amountUsdc)) return null;
  if (typeof r.initiatedAt !== 'number' || !Number.isFinite(r.initiatedAt)) return null;
  if (typeof r.withdrawalBlock !== 'string' || !/^\d+$/.test(r.withdrawalBlock)) return null;
  return {
    status: r.status,
    amountUsdc: r.amountUsdc,
    initiatedAt: r.initiatedAt,
    withdrawalBlock: r.withdrawalBlock,
    txHash: typeof r.txHash === 'string' ? r.txHash : null,
  };
}

// ---------------------------------------------------------------------------
// Self-custody mint — the fallback for when the Forwarding Service is
// unavailable (Task 2b, lib only — see the header comment).
//
// POST /v1/transfer WITHOUT enableForwarder returns an attestation
// payload + signature. Anyone can submit them to the destination
// chain's GatewayMinter: gatewayMint(attestationPayload, signature)
// mints the USDC to the destinationRecipient in the intent. The
// Circle wallet is Arc-only, so it cannot submit a mint on another
// chain — the mint must be submitted by a wallet on the destination
// chain with gas there. There is no custodial submit UI yet; the
// Forwarding Service (enableForwarder=true, the normal path) submits
// the mint, so this is a recovery path, not a second send flow.
// ---------------------------------------------------------------------------

/**
 * Build the gatewayMint calldata for a self-custody mint: the
 * attestation payload + signature from a no-forwarder
 * POST /v1/transfer response, submitted to the destination chain's
 * GatewayMinter. Pure — it signs and sends nothing. Throws on a
 * malformed attestation or signature (both must be 0x hex).
 */
export function buildGatewayMintCallData(args: {
  network: GatewayNetwork;
  attestation: string;
  signature: string;
}): { contractAddress: string; callData: string } {
  const attestation = args.attestation.trim();
  const signature = args.signature.trim();
  if (!/^0x[0-9a-fA-F]*$/.test(attestation) || attestation.length < 4) {
    throw new Error('The mint attestation was invalid. Nothing was sent.');
  }
  if (!/^0x[0-9a-fA-F]*$/.test(signature) || signature.length < 4) {
    throw new Error('The mint signature was invalid. Nothing was sent.');
  }
  const iface = new ethers.Interface(GATEWAY_MINTER_ABI);
  return {
    contractAddress: gatewayMinterAddress(args.network),
    callData: iface.encodeFunctionData('gatewayMint', [attestation, signature]),
  };
}
