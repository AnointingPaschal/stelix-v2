/**
 * Normal cross-chain bridge (LI.FI) — move any supported token between
 * chains, alongside the USDC-only CCTP flow in lib/cctp.ts (untouched).
 *
 * Why LI.FI: the public REST API at https://li.quest/v1 needs no API
 * key (75 quote requests / 2h without one — plenty for interactive
 * use), works over plain fetch (no SDK, no native modules), and its
 * live /v1/chains list (checked 2026-11-29) includes every chain the
 * wallet serves — Ethereum (1), BNB (56), Polygon (137), Base (8453),
 * Arc (5042) and Plasma (9745). A quote returns a ready-to-sign
 * transactionRequest, and /v1/status tracks the transfer afterwards.
 *
 * Rejected, with reasons:
 *   - deBridge DLN: also keyless and also lists Arc + Plasma, but it
 *     is solver-based with a 4 bps + flat native fee per order, an
 *     order can go unfilled (then it must be cancelled on the
 *     destination chain), and solvers only keep inventory in reserve
 *     assets (ETH / wETH / BNB / USDC / USDT) — WKC would need a
 *     swap leg anyway. LI.FI already routes through deBridge (among
 *     37 bridges) when it is the best route.
 *   - Across: intent-based, fast, and its current chain list does
 *     include Arc + Plasma — but its token set is essentially ETH /
 *     USDC / USDT, so WKC cannot be bridged, and its flow needs the
 *     Across SDK/API deposit calls rather than one ready-to-sign tx.
 *   - 1inch Fusion+ cross-chain: needs an API key and the Fusion+
 *     SDK (a new package install) plus an escrow flow; the plain
 *     1inch Swap API the wallet already uses is same-chain only.
 *
 * How it works:
 *   1. getBridgeQuote — GET /v1/quote for the exact token pair. The
 *      response carries the estimated receive amount, the minimum
 *      receive, gas + fee costs, a time estimate, the bridge used,
 *      and transactionRequest { to, data, value, gasLimit }.
 *   2. approveBridgeIfNeeded — ERC-20 allowance to the quote's
 *      approvalAddress (the LI.FI diamond or Permit2 proxy), only
 *      when short. Native tokens need no approval.
 *   3. executeBridge — the user signs the quote's transaction with
 *      the self-custody wallet (same signing path as swaps). The
 *      destination contract is checked against the verified diamond
 *      table below before anything is sent.
 *   4. pollBridgeStatus — GET /v1/status until DONE / FAILED.
 *
 * Contract addresses — the LI.FI diamond ("LiFiDiamond") per chain,
 * taken from LI.FI's own live /v1/chains response (2026-11-29) and
 * verified before use:
 *   - BNB (56): 0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE — BscScan
 *     labels it "LI.FI: LiFi Diamond" (contract LiFiDiamond,
 *     3.68M txs, active). The SAME address is the diamond on
 *     Ethereum (1), Base (8453) and Polygon (137) per the same
 *     /v1/chains response.
 *   - Arc (5042): 0xA4072583658Fae592A3506A42431cb6316a8d40b —
 *     254 bytes of code live on https://rpc.mainnet.arc.io
 *     (eth_getCode, 2026-11-29). The Arc explorer page itself was
 *     rate-limited when checked, so the explorer-label check there
 *     is still open — the address comes from LI.FI's live API.
 *   - Plasma (9745): 0x026F252016A7C47CDEf1F05a3Fc9E20C92a49C37 —
 *     254 bytes of code live on https://rpc.plasma.to (eth_getCode,
 *     2026-11-29). PlasmaScan returned 403 to the checker, so the
 *     explorer-label check there is still open — the address comes
 *     from LI.FI's live API.
 *   The quote's transactionRequest.to is ALWAYS the address actually
 *   sent to, and executeBridge refuses when it does not match this
 *   table for a known chain. The approvalAddress comes from the
 *   quote itself (live, never hardcoded).
 *
 * Arc native-asset quirk: Arc's native asset is USDC — LI.FI lists
 * it with 6 decimals (nonStandardNativeDecimals) at the precompile
 * address 0x3600…0000 — but the EVM RPC unit is still wei (18).
 * Quote amounts for Arc native are therefore parsed with 6 decimals,
 * and getBridgeTokenBalance converts the wei balance down to those
 * 6-decimal units. The tx value itself always comes from the quote.
 *
 * Signing: the self-custody mnemonic wallet signs, exactly like a
 * swap. No key material is logged or stored here.
 */
import { ethers } from 'ethers';
import {
  EVM_NATIVE_RPC_DECIMALS,
  getChain,
  getChainDisplayName,
  isChainUsable,
  type ChainConfig,
} from './chains';
import { ERC20_MIN_ABI, getProvider, type ImportedToken } from './balances';
import { recordBroadcastTx } from './localHistory';
import { waitForReceipt } from './signing';

/** Public LI.FI REST API — no key, no signup. */
export const LIFI_API_BASE = 'https://li.quest/v1';
export const LIFI_QUOTE_URL = `${LIFI_API_BASE}/quote`;
export const LIFI_STATUS_URL = `${LIFI_API_BASE}/status`;

/** Quotes go stale fast (LI.FI docs: ~60s) — execution refuses a
 *  quote older than this, so a stale minimum-receive is never signed. */
export const LIFI_QUOTE_TTL_MS = 60_000;
/** Quote fetch timeout (same 10s budget as the swap quote path). */
export const LIFI_QUOTE_TIMEOUT_MS = 10_000;
/** Status polling: every 10s, up to 30 minutes. */
export const LIFI_STATUS_POLL_INTERVAL_MS = 10_000;
export const LIFI_STATUS_TIMEOUT_MS = 30 * 60 * 1000;

/** LI.FI diamond (LiFiDiamond) per numeric chain id — see header. */
export const LIFI_DIAMOND_ADDRESSES: Record<number, string> = {
  1: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
  56: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
  137: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
  8453: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
  5042: '0xA4072583658Fae592A3506A42431cb6316a8d40b',
  9745: '0x026F252016A7C47CDEf1F05a3Fc9E20C92a49C37',
};

/** Arc's native USDC as LI.FI addresses it (the 0x3600 precompile). */
export const ARC_NATIVE_USDC_ADDRESS = '0x3600000000000000000000000000000000000000';
/** Zero address — LI.FI's native-token sentinel on every other chain. */
export const NATIVE_TOKEN_ADDRESS = '0x0000000000000000000000000000000000000000';

/** WKC (Wiki Cat) on BNB — verified on BscScan (WIKI CAT, 18 decimals)
 *  and on LI.FI /v1/token (symbol WKC, decimals 18,
 *  verificationStatus verified, 2026-11-29). The wallet's own tests
 *  already use this address for WKC on BSC. */
export const WKC_BNB_ADDRESS = '0x6Ec90334d89dBdc89E08A133271be3d104128Edb';

/** Stablecoin decimals per Stelix chain id. BNB USDT/USDC are
 *  18 decimals (not 6 — see chains.ts); every other listed
 *  stablecoin here is 6. Only chains with a verified address in
 *  chains.ts appear here. */
const STABLE_DECIMALS: Record<string, { USDT?: number; USDC?: number }> = {
  bnb: { USDT: 18, USDC: 18 },
  'arc-mainnet': { USDC: 6 },
  ethereum: { USDT: 6, USDC: 6 },
  base: { USDC: 6 },
  polygon: { USDT: 6, USDC: 6 },
  plasma: { USDT: 6, USDC: 6 },
};

export class BridgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BridgeError';
  }
}

export interface BridgeToken {
  /** Stelix chain id. */
  chainId: string;
  /** ERC-20 address, or '' for the chain's native asset. */
  address: string;
  symbol: string;
  name: string;
  /** Decimals the quote amount is denominated in (Arc native = 6,
   *  every other native = 18, see header). */
  decimals: number;
}

/** Is this the chain's native asset ('' address)? */
export function isNativeBridgeToken(token: BridgeToken): boolean {
  return token.address === '';
}

/**
 * Tokens the normal bridge can send from a chain: the native asset,
 * the chain's verified USDT/USDC, WKC on BNB, and any token the user
 * imported on that chain. Nothing here is guessed — stablecoin
 * addresses come from chains.ts, WKC is verified (see header).
 */
export function bridgeTokensForChain(chain: ChainConfig, imported: ImportedToken[] = []): BridgeToken[] {
  const out: BridgeToken[] = [];
  const seen = new Set<string>();
  const push = (t: BridgeToken) => {
    const key = t.address.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(t);
  };
  push({
    chainId: chain.id,
    address: '',
    symbol: chain.nativeSymbol,
    name: chain.nativeName,
    decimals: chain.id === 'arc-mainnet' ? 6 : EVM_NATIVE_RPC_DECIMALS,
  });
  const stables = chain.stablecoins;
  if (stables?.USDT) {
    push({
      chainId: chain.id,
      address: stables.USDT,
      symbol: 'USDT',
      name: chain.id === 'plasma' ? 'USDT0' : 'Tether USD',
      decimals: STABLE_DECIMALS[chain.id]?.USDT ?? 6,
    });
  }
  if (stables?.USDC) {
    push({
      chainId: chain.id,
      address: stables.USDC,
      symbol: 'USDC',
      name: 'USD Coin',
      decimals: STABLE_DECIMALS[chain.id]?.USDC ?? 6,
    });
  }
  if (chain.id === 'bnb') {
    push({
      chainId: chain.id,
      address: WKC_BNB_ADDRESS,
      symbol: 'WKC',
      name: 'Wiki Cat',
      decimals: 18,
    });
  }
  for (const t of imported) {
    if (t.chainId !== chain.id || !ethers.isAddress(t.address)) continue;
    push({ chainId: chain.id, address: t.address, symbol: t.symbol, name: t.name, decimals: t.decimals });
  }
  return out;
}

/**
 * Chains the normal bridge can serve: usable, EVM, mainnet chains
 * the wallet serves. LI.FI supports all six (verified live in
 * /v1/chains, 2026-11-29) — including BNB, which CCTP cannot serve.
 * Solana / Pi are non-EVM and never appear here.
 */
export function supportedNormalBridgeChains(chains: ChainConfig[]): ChainConfig[] {
  return chains.filter((c) => c.kind === 'evm' && !c.testnet && isChainUsable(c) && c.chainId !== null);
}

/** The token address LI.FI expects in a quote: Arc native is the
 *  0x3600 precompile, every other native is the zero address. */
export function lifiTokenAddress(token: BridgeToken): string {
  if (token.address !== '') return token.address;
  return token.chainId === 'arc-mainnet' ? ARC_NATIVE_USDC_ADDRESS : NATIVE_TOKEN_ADDRESS;
}

// ---------------------------------------------------------------------------
// Quotes
// ---------------------------------------------------------------------------

export interface LifiQuote {
  id: string;
  /** Bridge / exchange that will run the transfer (e.g. 'stargateV2'). */
  tool: string;
  toolName: string;
  fromChainId: number;
  toChainId: number;
  fromToken: BridgeToken;
  toToken: BridgeToken;
  /** Amount in, in the from-token's decimals. */
  fromAmountRaw: bigint;
  /** Estimated amount out, in the to-token's decimals. */
  toAmountRaw: bigint;
  /** Minimum receive after slippage, in the to-token's decimals. */
  toAmountMinRaw: bigint;
  /** Gas cost of the source tx: raw amount + token + USD, when LI.FI reports it. */
  gasCost: { amountRaw: bigint; symbol: string; amountUsd: number | null } | null;
  /** Total bridge fee in USD, when LI.FI reports one (0 = none reported). */
  feeUsd: number;
  /** Estimated time to delivery, in seconds (null when not reported). */
  executionDurationSeconds: number | null;
  /** Address the user must approve (ERC-20 only) — from the quote, live. */
  approvalAddress: string | null;
  /** Ready-to-sign transaction (source chain). */
  transactionRequest: { to: string; data: string; value: bigint; gasLimit: bigint | null };
  quotedAt: number;
}

export interface BridgeQuoteRequest {
  fromChainId: string; // Stelix chain id
  toChainId: string; // Stelix chain id
  fromToken: BridgeToken;
  toToken: BridgeToken;
  /** Amount in, in the from-token's decimals. */
  fromAmountRaw: bigint;
  fromAddress: string;
  /** Slippage in basis points (default 50 = 0.5%). */
  slippageBps?: number;
}

type FetchFn = (url: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
}

function asBigint(v: unknown): bigint | null {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return BigInt(Math.trunc(v));
  if (typeof v === 'string' && /^-?\d+$/.test(v)) {
    try {
      return BigInt(v);
    } catch {
      return null;
    }
  }
  if (typeof v === 'string' && /^0x[0-9a-fA-F]+$/.test(v)) {
    try {
      return BigInt(v);
    } catch {
      return null;
    }
  }
  return null;
}

function asNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function asString(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

/**
 * Parse a LI.FI /v1/quote response into a LifiQuote. Pure — throws
 * BridgeError on anything missing or malformed, so a bad API reply
 * can never become a transaction. The destination contract is NOT
 * checked here (executeBridge owns that check, against the verified
 * diamond table, right before signing).
 */
export function parseLifiQuote(body: unknown, req: BridgeQuoteRequest): LifiQuote {
  const root = asRecord(body);
  if (!root) throw new BridgeError('No route is available for this transfer right now.');
  const action = asRecord(root.action);
  const estimate = asRecord(root.estimate);
  const txReq = asRecord(root.transactionRequest);
  if (!action || !estimate || !txReq) {
    throw new BridgeError('No route is available for this transfer right now.');
  }
  const toAmount = asBigint(estimate.toAmount);
  const toAmountMin = asBigint(estimate.toAmountMin);
  if (toAmount === null || toAmountMin === null || toAmount <= 0n) {
    throw new BridgeError('No route is available for this transfer right now.');
  }
  const to = asString(txReq.to);
  const data = asString(txReq.data);
  const value = asBigint(txReq.value ?? '0');
  if (!to || !ethers.isAddress(to) || !data || !data.startsWith('0x') || value === null) {
    throw new BridgeError('No route is available for this transfer right now.');
  }
  const fromChainId = asNumber(action.fromChainId);
  const toChainId = asNumber(action.toChainId);
  if (fromChainId === null || toChainId === null) {
    throw new BridgeError('No route is available for this transfer right now.');
  }
  const gasLimit = asBigint(txReq.gasLimit ?? null);
  const tool = asString(root.tool) ?? '';
  const toolDetails = asRecord(root.toolDetails);
  const toolName = asString(toolDetails?.name) ?? tool;

  // Gas cost: first gasCosts entry (the source-chain send).
  let gasCost: LifiQuote['gasCost'] = null;
  const gasCosts = Array.isArray(estimate.gasCosts) ? estimate.gasCosts : [];
  const firstGas = asRecord(gasCosts[0]);
  if (firstGas) {
    const amountRaw = asBigint(firstGas.amount);
    const token = asRecord(firstGas.token);
    const symbol = asString(token?.symbol);
    if (amountRaw !== null && symbol) {
      gasCost = { amountRaw, symbol, amountUsd: asNumber(firstGas.amountUSD) };
    }
  }
  // Bridge fee: sum of feeCosts amounts in USD.
  let feeUsd = 0;
  const feeCosts = Array.isArray(estimate.feeCosts) ? estimate.feeCosts : [];
  for (const item of feeCosts) {
    const rec = asRecord(item);
    const usd = rec ? asNumber(rec.amountUSD) : null;
    if (usd !== null) feeUsd += usd;
  }
  const approvalAddressRaw = asString(estimate.approvalAddress);
  return {
    id: asString(root.id) ?? '',
    tool,
    toolName,
    fromChainId,
    toChainId,
    fromToken: req.fromToken,
    toToken: req.toToken,
    fromAmountRaw: req.fromAmountRaw,
    toAmountRaw: toAmount,
    toAmountMinRaw: toAmountMin,
    gasCost,
    feeUsd,
    executionDurationSeconds: asNumber(estimate.executionDuration),
    approvalAddress:
      approvalAddressRaw && ethers.isAddress(approvalAddressRaw) ? approvalAddressRaw : null,
    transactionRequest: { to, data, value, gasLimit },
    quotedAt: Date.now(),
  };
}

/**
 * Live quote from LI.FI for the exact token pair. Throws BridgeError
 * with a plain message when no route exists or the API cannot be
 * reached — the caller shows the message and offers the closest
 * working alternative (see findFallbackQuote), never a dead end.
 */
export async function getBridgeQuote(
  req: BridgeQuoteRequest,
  fetchFn?: FetchFn,
): Promise<LifiQuote> {
  const fromChain = getChain(req.fromChainId);
  const toChain = getChain(req.toChainId);
  if (fromChain.kind !== 'evm' || fromChain.chainId === null) {
    throw new BridgeError(`${getChainDisplayName(fromChain)} cannot send this transfer.`);
  }
  if (toChain.kind !== 'evm' || toChain.chainId === null) {
    throw new BridgeError(`${getChainDisplayName(toChain)} cannot receive this transfer.`);
  }
  if (req.fromAmountRaw <= 0n) throw new BridgeError('Enter an amount to bridge.');
  if (!ethers.isAddress(req.fromAddress)) throw new BridgeError('Your wallet address is missing.');
  const slippage = (req.slippageBps ?? 50) / 10_000;
  const url =
    `${LIFI_QUOTE_URL}?fromChain=${fromChain.chainId}` +
    `&toChain=${toChain.chainId}` +
    `&fromToken=${encodeURIComponent(lifiTokenAddress(req.fromToken))}` +
    `&toToken=${encodeURIComponent(lifiTokenAddress(req.toToken))}` +
    `&fromAmount=${req.fromAmountRaw.toString()}` +
    `&fromAddress=${encodeURIComponent(req.fromAddress)}` +
    `&toAddress=${encodeURIComponent(req.fromAddress)}` +
    `&slippage=${slippage}`;
  const doFetch: FetchFn =
    fetchFn ??
    ((u: string, init?: { signal?: AbortSignal }) =>
      fetch(u, init) as Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LIFI_QUOTE_TIMEOUT_MS);
  try {
    const res = await doFetch(url, { signal: ctrl.signal });
    if (!res.ok) {
      throw new BridgeError('No route is available for this transfer right now.');
    }
    const body = await res.json().catch(() => null);
    return parseLifiQuote(body, req);
  } catch (e) {
    if (e instanceof BridgeError) throw e;
    throw new BridgeError('No route is available for this transfer right now.');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Closest working alternatives when the chosen pair has no route.
 * Tries, in order: the same token into USDT on the destination, USDT
 * into the chosen receive token, then USDT into USDT. Returns the
 * first quote that exists, with a plain label the UI can offer as a
 * button — or null when nothing works, in which case the UI offers
 * the destination picker instead of a dead end.
 */
export async function findFallbackQuote(
  req: BridgeQuoteRequest,
  fetchFn?: FetchFn,
): Promise<{ quote: LifiQuote; label: string } | null> {
  const fromChain = getChain(req.fromChainId);
  const toChain = getChain(req.toChainId);
  const fromTokens = bridgeTokensForChain(fromChain);
  const toTokens = bridgeTokensForChain(toChain);
  const usdt = (list: BridgeToken[]) => list.find((t) => t.symbol === 'USDT') ?? null;
  const fromUsdt = usdt(fromTokens);
  const toUsdt = usdt(toTokens);
  const attempts: { from: BridgeToken; to: BridgeToken; label: string }[] = [];
  if (req.fromToken.symbol !== 'USDT' && toUsdt) {
    attempts.push({
      from: req.fromToken,
      to: toUsdt,
      label: `Receive USDT on ${getChainDisplayName(toChain)} instead`,
    });
  }
  if (req.toToken.symbol !== 'USDT' && fromUsdt) {
    attempts.push({
      from: fromUsdt,
      to: req.toToken,
      label: `Send USDT from ${getChainDisplayName(fromChain)} instead`,
    });
  }
  if (fromUsdt && toUsdt && req.fromToken.symbol !== 'USDT') {
    attempts.push({
      from: fromUsdt,
      to: toUsdt,
      label: `Send USDT to USDT on ${getChainDisplayName(toChain)} instead`,
    });
  }
  for (const a of attempts) {
    try {
      // The fallback is quoted for the same human amount: re-parse
      // the amount in the fallback token's decimals when they differ.
      let amountRaw = req.fromAmountRaw;
      if (a.from.decimals !== req.fromToken.decimals) {
        const human = ethers.formatUnits(req.fromAmountRaw, req.fromToken.decimals);
        amountRaw = ethers.parseUnits(human, a.from.decimals);
      }
      const quote = await getBridgeQuote({ ...req, fromToken: a.from, toToken: a.to, fromAmountRaw: amountRaw }, fetchFn);
      return { quote, label: a.label };
    } catch {
      continue;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------

/**
 * Balance of a bridge token, in the token's quote decimals. Native
 * balances arrive from the RPC in wei (always 18) and are converted
 * down when the token's quote decimals are fewer — Arc native USDC
 * (6) is the case in point (see header). ERC-20 balances are read
 * as-is. Returns null when the RPC cannot answer.
 */
export async function getBridgeTokenBalance(
  chainId: string,
  token: BridgeToken,
  owner: string,
): Promise<bigint | null> {
  try {
    const chain = getChain(chainId);
    if (chain.kind !== 'evm' || chain.chainId === null) return null;
    if (!ethers.isAddress(owner)) return null;
    const provider = getProvider(chain);
    if (token.address === '') {
      const raw = await provider.getBalance(owner);
      if (token.decimals < EVM_NATIVE_RPC_DECIMALS) {
        return raw / 10n ** BigInt(EVM_NATIVE_RPC_DECIMALS - token.decimals);
      }
      return raw;
    }
    const contract = new ethers.Contract(token.address, ERC20_MIN_ABI, provider);
    return (await contract.balanceOf(owner)) as bigint;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Execution (approve-if-needed + send, same signing path as swaps)
// ---------------------------------------------------------------------------

export interface BridgeExecutionResult {
  hash: string;
  blockNumber: number | null;
  /** Hash of the ERC-20 approve tx when one was needed, else null. */
  approveHash: string | null;
}

/**
 * Approve the quote's approvalAddress to spend the token, only when
 * the current allowance is short. Native tokens need no approval.
 * Returns the approval tx hash, or null when already allowed.
 */
export async function approveBridgeIfNeeded(
  signer: ethers.Signer,
  chainId: string,
  token: BridgeToken,
  spender: string,
  amountRaw: bigint,
): Promise<string | null> {
  if (token.address === '') return null;
  if (!ethers.isAddress(spender)) throw new BridgeError('The approval address is missing.');
  const from = await signer.getAddress();
  const contract = new ethers.Contract(token.address, ERC20_MIN_ABI, signer);
  const allowance = (await contract.allowance(from, spender)) as bigint;
  if (allowance >= amountRaw) return null;
  const approveAbi = ['function approve(address spender, uint256 amount) returns (bool)'] as const;
  const tokenWithApprove = new ethers.Contract(token.address, approveAbi, signer);
  const tx = (await tokenWithApprove.approve(spender, amountRaw)) as ethers.TransactionResponse;
  await recordBroadcastTx({
    hash: tx.hash,
    chain: chainId,
    wallet: from,
    type: 'approve',
    tokenSymbol: token.symbol,
    tokenAddress: token.address,
    amount: ethers.formatUnits(amountRaw, token.decimals),
    amountRaw: amountRaw.toString(),
    from,
    to: spender,
    timestamp: Date.now(),
  });
  await waitForReceipt(tx, 'The approval did not go through — nothing was bridged. Try again.');
  return tx.hash;
}

/**
 * Execute a live LI.FI quote: sign the quote's transaction with the
 * user's wallet and wait for it to mine. Checks, before signing:
 * the quote is fresh (<= 60s), the destination is the verified LI.FI
 * diamond for the source chain, and the chain id matches. Never
 * sends a stale quote or a quote pointing at an unknown contract.
 */
export async function executeBridge(
  signer: ethers.Signer,
  quote: LifiQuote,
  meta?: { fromSymbol?: string; amountInHuman?: string },
): Promise<BridgeExecutionResult> {
  const chain = getChain(quote.fromToken.chainId);
  if (chain.kind !== 'evm' || chain.chainId === null) {
    throw new BridgeError(`${getChainDisplayName(chain)} cannot send this transfer.`);
  }
  if (Date.now() - quote.quotedAt > LIFI_QUOTE_TTL_MS) {
    throw new BridgeError(
      'This quote is out of date — get a fresh quote and try again. Nothing was sent.',
    );
  }
  if (quote.fromChainId !== chain.chainId) {
    throw new BridgeError('This quote is for a different chain. Nothing was sent.');
  }
  const expectedDiamond = LIFI_DIAMOND_ADDRESSES[chain.chainId];
  if (expectedDiamond && quote.transactionRequest.to.toLowerCase() !== expectedDiamond.toLowerCase()) {
    throw new BridgeError('This quote points somewhere unexpected. Nothing was sent.');
  }
  const fromAddress = await signer.getAddress();
  let approveHash: string | null = null;
  if (quote.approvalAddress && quote.fromToken.address !== '') {
    approveHash = await approveBridgeIfNeeded(
      signer,
      quote.fromToken.chainId,
      quote.fromToken,
      quote.approvalAddress,
      quote.fromAmountRaw,
    );
  }
  const sent = await signer.sendTransaction({
    to: quote.transactionRequest.to,
    data: quote.transactionRequest.data,
    value: quote.transactionRequest.value,
    ...(quote.transactionRequest.gasLimit !== null
      ? { gasLimit: quote.transactionRequest.gasLimit }
      : {}),
  });
  await recordBroadcastTx({
    hash: sent.hash,
    chain: quote.fromToken.chainId,
    wallet: fromAddress,
    type: 'bridge',
    tokenSymbol: meta?.fromSymbol ?? quote.fromToken.symbol,
    tokenAddress: quote.fromToken.address || null,
    amount: meta?.amountInHuman ?? '',
    amountRaw: quote.fromAmountRaw.toString(),
    from: fromAddress,
    to: quote.transactionRequest.to,
    timestamp: Date.now(),
  });
  const receipt = await waitForReceipt(sent, 'The bridge step did not go through — nothing was bridged. Try again.');
  return { hash: receipt?.hash ?? sent.hash, blockNumber: receipt?.blockNumber ?? null, approveHash };
}

// ---------------------------------------------------------------------------
// Status tracking (GET /v1/status)
// ---------------------------------------------------------------------------

export type BridgeTransferStatus = 'PENDING' | 'DONE' | 'FAILED' | 'NOT_FOUND';

export interface BridgeStatusResult {
  status: BridgeTransferStatus;
  /** COMPLETED / PARTIAL / REFUNDED when DONE; detail when FAILED. */
  substatus: string | null;
  /** Destination-chain tx hash once the transfer lands. */
  receivingTxHash: string | null;
  /** Amount actually received, in the to-token's decimals. */
  receivingAmountRaw: bigint | null;
}

function parseBridgeStatus(body: unknown): BridgeStatusResult | null {
  const root = asRecord(body);
  if (!root) return null;
  const status = asString(root.status);
  if (status !== 'PENDING' && status !== 'DONE' && status !== 'FAILED' && status !== 'NOT_FOUND') {
    return null;
  }
  const receiving = asRecord(root.receiving);
  const amountRaw = receiving ? asBigint(receiving.amount) : null;
  return {
    status,
    substatus: asString(root.substatus),
    receivingTxHash: receiving ? asString(receiving.txHash) : null,
    receivingAmountRaw: amountRaw,
  };
}

/**
 * Poll LI.FI until the transfer is DONE or FAILED. NOT_FOUND while
 * the tx is still indexing is treated as pending, not an error.
 * A real fetch failure throws BridgeError — the caller keeps the tx
 * in History so the transfer can be checked again later.
 */
export async function pollBridgeStatus(args: {
  txHash: string;
  bridge: string;
  fromChainId: number;
  toChainId: number;
  fetchFn?: FetchFn;
  pollIntervalMs?: number;
  timeoutMs?: number;
}): Promise<BridgeStatusResult> {
  const interval = args.pollIntervalMs ?? LIFI_STATUS_POLL_INTERVAL_MS;
  const timeout = args.timeoutMs ?? LIFI_STATUS_TIMEOUT_MS;
  const doFetch: FetchFn =
    args.fetchFn ??
    ((u: string) => fetch(u) as Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>);
  const url =
    `${LIFI_STATUS_URL}?txHash=${encodeURIComponent(args.txHash)}` +
    `&bridge=${encodeURIComponent(args.bridge)}` +
    `&fromChain=${args.fromChainId}&toChain=${args.toChainId}`;
  const started = Date.now();
  for (;;) {
    let res: { ok: boolean; status: number; json: () => Promise<unknown> };
    try {
      res = await doFetch(url);
    } catch {
      throw new BridgeError('Could not check whether your transfer arrived. Try again.');
    }
    if (res.ok) {
      const body = await res.json().catch(() => null);
      const parsed = parseBridgeStatus(body);
      if (parsed && (parsed.status === 'DONE' || parsed.status === 'FAILED')) return parsed;
    }
    if (Date.now() - started >= timeout) {
      throw new BridgeError(
        'Your transfer is not confirmed yet. Keep this transaction in History and check again later.',
      );
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}
