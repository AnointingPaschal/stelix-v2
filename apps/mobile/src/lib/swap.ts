/**
 * LIVE swap quotes + LIVE swap execution — no fake swaps, no fake success.
 *
 * Quote sources (in order):
 *   1. 1inch Swap API v6 — GET https://api.1inch.dev/swap/v6.0/<chain>/quote
 *      Requires EXPO_PUBLIC_ONEINCH_API_KEY (header `Authorization: Bearer <key>`).
 *      Without the key this source is skipped, not faked.
 *   2. PancakeSwap router quote on BNB (chain 56) via ethers callStatic
 *      getAmountsOut — no key needed. Router:
 *      0x10ED43C718714eb63d5aA57B78B54704E256024E (PancakeSwap V2, well-known).
 *      Other chains have no on-chain fallback wired yet.
 *
 * Execution (executeSwap, signed by the user's wallet):
 *   - BNB: PancakeSwap V2 router directly — approve (only when the
 *     allowance is short) + swapExactETHForTokens / swapExactTokensForETH
 *     / swapExactTokensForTokens, with the quoted min-receive as
 *     amountOutMin and a 20-minute deadline. Native BNB routes via WBNB.
 *   - Other EVM chains: 1inch Swap API v6 /swap when the API key is set
 *     (the API returns the unsigned tx; the user signs it).
 *   - Arc: NO router is wired in ROUTER_ADDRESSES below. Uniswap
 *     V2/V3 router addresses are published for Arc MAINNET (5042)
 *     only; they are not wired as a swap router yet, so Arc swaps
 *     refuse with an honest "router not confirmed yet" error — never
 *     a fake swap — until a router is registered in ROUTER_ADDRESSES.
 */
import { ethers } from 'ethers';
import { EVM_NATIVE_RPC_DECIMALS, getChain, getChainDisplayName, isArcChainId, VAULT_DEFAULTS } from './chains';
import { getProvider } from './balances';
import { recordBroadcastTx } from './localHistory';
import { waitForReceipt } from './signing';

export const PANCAKESWAP_V2_ROUTER = '0x10ED43C718714eb63d5aA57B78B54704E256024E';
/** WBNB — the wrapped-native hop for PancakeSwap V2 paths on BNB. */
export const WBNB_ADDRESS = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';
/** 1inch native-asset sentinel (also accepted as '' from callers). */
export const NATIVE_SENTINEL = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';

/** DEX router per chain — ONLY addresses verified on that chain.
 *  null = no router confirmed for this chain; swaps refuse honestly. */
export const ROUTER_ADDRESSES: Record<string, string | null> = {
  bnb: PANCAKESWAP_V2_ROUTER,
  'arc-mainnet': null, // Arc router NOT wired yet — see header comment
  arc: null, // Arc Testnet — same: no router wired yet
  base: null,
  ethereum: null,
  polygon: null,
};

const ROUTER_SWAP_ABI = [
  'function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)',
  'function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)',
  'function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)',
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)',
] as const;

const ERC20_ALLOWANCE_ABI = [
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
] as const;

export interface SwapQuoteRequest {
  chainId: string;
  fromTokenAddress: string; // ERC-20 address, or the chain's native sentinel for 1inch
  toTokenAddress: string;
  /** Amount in, in token units (human-readable, e.g. 0.5). */
  amountIn: number;
  fromDecimals: number;
  toDecimals: number;
  slippageBps?: number; // default 150 = 1.5%
}

export interface SwapQuote {
  chainId: string;
  fromTokenAddress: string;
  toTokenAddress: string;
  amountIn: string; // raw units
  amountOut: string; // raw units, quoted
  amountOutHuman: number;
  minReceive: string; // raw units, after slippage
  minReceiveHuman: number;
  priceImpactBps: number | null; // null when the quote source gives no impact
  slippageBps: number;
  source: '1inch' | 'pancakeswap';
  quotedAt: number;
}

export class SwapQuoteUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SwapQuoteUnavailableError';
  }
}

export class SwapExecutionUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SwapExecutionUnavailableError';
  }
}

/** Backwards-compatible alias (old name). */
export { SwapExecutionUnavailableError as SwapExecutionNotWiredError };

function getOneInchApiKey(): string | null {
  const v =
    typeof process !== 'undefined'
      ? (process.env as Record<string, string | undefined>).EXPO_PUBLIC_ONEINCH_API_KEY
      : undefined;
  return v && v.length > 0 ? v : null;
}

function minReceiveRaw(amountOut: bigint, slippageBps: number): bigint {
  return (amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
}

async function quoteOneInch(req: SwapQuoteRequest, slippageBps: number): Promise<SwapQuote | null> {
  const apiKey = getOneInchApiKey();
  if (!apiKey) return null;
  const chain = getChain(req.chainId);
  if (chain.chainId === null) return null;
  const amountRaw = ethers.parseUnits(req.amountIn.toString(), req.fromDecimals).toString();
  const src = req.fromTokenAddress || NATIVE_SENTINEL;
  const dst = req.toTokenAddress || NATIVE_SENTINEL;
  const url =
    `https://api.1inch.dev/swap/v6.0/${chain.chainId}/quote` +
    `?src=${encodeURIComponent(src)}&dst=${encodeURIComponent(dst)}&amount=${amountRaw}`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return null;
    const json = await res.json();
    const toAmount = typeof json?.dstAmount === 'string' ? BigInt(json.dstAmount) : null;
    if (toAmount === null) return null;
    const min = minReceiveRaw(toAmount, slippageBps);
    return {
      chainId: req.chainId,
      fromTokenAddress: req.fromTokenAddress,
      toTokenAddress: req.toTokenAddress,
      amountIn: amountRaw,
      amountOut: toAmount.toString(),
      amountOutHuman: Number(ethers.formatUnits(toAmount, req.toDecimals)),
      minReceive: min.toString(),
      minReceiveHuman: Number(ethers.formatUnits(min, req.toDecimals)),
      priceImpactBps: null, // 1inch v6 quote does not return price impact
      slippageBps,
      source: '1inch',
      quotedAt: Date.now(),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** PancakeSwap path for a quote: native ('', or the 1inch sentinel) routes
 *  via WBNB; token-to-token routes via WBNB too. */
export function pancakeSwapPath(fromTokenAddress: string, toTokenAddress: string): string[] {
  const from = !fromTokenAddress || fromTokenAddress.toLowerCase() === NATIVE_SENTINEL.toLowerCase() ? WBNB_ADDRESS : fromTokenAddress;
  const to = !toTokenAddress || toTokenAddress.toLowerCase() === NATIVE_SENTINEL.toLowerCase() ? WBNB_ADDRESS : toTokenAddress;
  if (from.toLowerCase() === to.toLowerCase()) throw new SwapQuoteUnavailableError('Swap source and destination are the same token.');
  if (from.toLowerCase() === WBNB_ADDRESS.toLowerCase() || to.toLowerCase() === WBNB_ADDRESS.toLowerCase()) {
    return [from, to];
  }
  return [from, WBNB_ADDRESS, to];
}

async function quotePancakeSwap(req: SwapQuoteRequest, slippageBps: number): Promise<SwapQuote | null> {
  const chain = getChain(req.chainId);
  if (chain.id !== 'bnb' || chain.chainId === null) return null;
  try {
    const provider = getProvider(chain);
    const router = new ethers.Contract(PANCAKESWAP_V2_ROUTER, ROUTER_SWAP_ABI, provider);
    const amountRaw = ethers.parseUnits(req.amountIn.toString(), req.fromDecimals);
    const path = pancakeSwapPath(req.fromTokenAddress, req.toTokenAddress);
    const amounts = (await router.getAmountsOut.staticCall(amountRaw, path)) as bigint[];
    if (!amounts || amounts.length < 2) return null;
    const toAmount = amounts[amounts.length - 1];
    const min = minReceiveRaw(toAmount, slippageBps);
    return {
      chainId: req.chainId,
      fromTokenAddress: req.fromTokenAddress,
      toTokenAddress: req.toTokenAddress,
      amountIn: amountRaw.toString(),
      amountOut: toAmount.toString(),
      amountOutHuman: Number(ethers.formatUnits(toAmount, req.toDecimals)),
      minReceive: min.toString(),
      minReceiveHuman: Number(ethers.formatUnits(min, req.toDecimals)),
      priceImpactBps: null, // getAmountsOut gives no pool-impact figure; the vault impact guard (vault.ts) applies at execution
      slippageBps,
      source: 'pancakeswap',
      quotedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

/** Live quote, or throws SwapQuoteUnavailableError with the exact reason. */
export async function getSwapQuote(req: SwapQuoteRequest): Promise<SwapQuote> {
  const slippageBps = req.slippageBps ?? VAULT_DEFAULTS.slippageBps;
  if (req.amountIn <= 0) throw new SwapQuoteUnavailableError('Swap amount must be greater than 0.');
  const oneInch = await quoteOneInch(req, slippageBps);
  if (oneInch) return oneInch;
  const pcs = await quotePancakeSwap(req, slippageBps);
  if (pcs) return pcs;
  throw new SwapQuoteUnavailableError('No live swap quote is available right now. No swap was executed.');
}

export interface SwapExecutionResult {
  hash: string;
  blockNumber: number | null;
  /** Hash of the ERC-20 approve tx when one was needed, else null. */
  approveHash: string | null;
}

/**
 * Display metadata the quote does not carry (symbols, human amount-in).
 * The Swap screen passes it so the local ledger can record the swap
 * with real symbols instead of bare addresses; all fields are optional
 * so a caller without them still executes — the record just carries
 * less display detail, never a guessed symbol.
 */
export interface SwapRecordMeta {
  fromSymbol?: string;
  toSymbol?: string;
  /** Human-readable amount in (e.g. '0.1'), as typed by the user. */
  amountInHuman?: string;
}

/**
 * Execute a REAL swap from a live quote, signed by the user's wallet.
 *
 * BNB: PancakeSwap V2 (approve only when the allowance is short, then
 * the router swap with the quote's min-receive and a 20-minute
 * deadline). Other EVM chains: 1inch Swap API v6 /swap when the API key
 * is set. Arc (and any chain with no confirmed router and no 1inch
 * key): throws SwapExecutionUnavailableError — never a fake swap.
 *
 * The quote must be fresh: execution re-checks the quote is younger
 * than 5 minutes, so a stale min-receive cannot be signed.
 */
export async function executeSwap(
  signer: ethers.Signer,
  quote: SwapQuote,
  meta?: SwapRecordMeta,
): Promise<SwapExecutionResult> {
  const chain = getChain(quote.chainId);
  if (chain.kind !== 'evm' || chain.chainId === null) {
    throw new SwapExecutionUnavailableError(
      `${getChainDisplayName(chain)} swaps are not available. No swap was made.`,
    );
  }
  if (Date.now() - quote.quotedAt > 5 * 60_000) {
    throw new SwapExecutionUnavailableError(
      'This quote is stale (older than 5 minutes). Get a fresh quote before swapping — no swap was executed.',
    );
  }
  // Router availability is checked BEFORE the signer is touched, so a
  // refused swap never asks for (or needs) a signature.
  // Both Arc ids: 'arc-mainnet' (5042) and 'arc' (testnet, 5042002).
  if (isArcChainId(chain.id)) {
    throw new SwapExecutionUnavailableError(
      'Swaps are not available on Arc yet. No swap was made. BNB swaps are available via PancakeSwap.',
    );
  }
  if (chain.id !== 'bnb' && !getOneInchApiKey()) {
    throw new SwapExecutionUnavailableError(
      'Swap execution is unavailable on this chain. No swap was made.',
    );
  }
  const fromAddress = await signer.getAddress();
  const amountIn = BigInt(quote.amountIn);
  const amountOutMin = BigInt(quote.minReceive);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 20 * 60);
  const fromNative = !quote.fromTokenAddress || quote.fromTokenAddress.toLowerCase() === NATIVE_SENTINEL.toLowerCase();
  const toNative = !quote.toTokenAddress || quote.toTokenAddress.toLowerCase() === NATIVE_SENTINEL.toLowerCase();

  if (chain.id === 'bnb') {
    return executePancakeSwap(signer, fromAddress, quote, amountIn, amountOutMin, deadline, fromNative, toNative, meta);
  }
  return executeOneInchSwap(signer, fromAddress, quote, amountIn, chain.chainId, meta);
}

export interface SwapFeeEstimate {
  feeNative: string;
  feeUsd: number | null;
  gasLimit: bigint;
  /**
   * True when the live RPC estimate reverted and the fee was priced
   * from a fixed gas budget instead (see estimateSwapFee). Still an
   * honest estimate — never an invented exact fee — but the caller
   * must not present it as a measured one.
   */
  fallback: boolean;
}

/** Live gas estimate for a PancakeSwap (BNB) swap from a fresh quote.
 *  Returns null only when no estimate is possible at all — non-BNB
 *  chains (1inch builds the tx at execution time), Arc (no router),
 *  or the RPC not answering for a gas price.
 *
 *  ROOT CAUSE of "Network fee could not be estimated" (2026-11-29):
 *  `provider.estimateGas` simulates the swap against the CURRENT chain
 *  state, and a token→… swap reverts in simulation while the router
 *  still has no allowance — the approval only happens at execution
 *  time. So every first-time token swap failed estimation and the user
 *  was told the fee would appear "before you approve" — it never did.
 *  Fix: when the live estimate reverts, price the fee from a fixed gas
 *  budget instead (approve + swap for a token in, swap only for native
 *  in) times the live gas price. The gas price is still live; only the
 *  gas limit is a budget. Never throws. */
export async function estimateSwapFee(
  quote: SwapQuote,
  fromAddress: string,
  nativePriceUsd: number | null,
): Promise<SwapFeeEstimate | null> {
  if (quote.chainId !== 'bnb') return null;
  try {
    const chain = getChain(quote.chainId);
    const provider = getProvider(chain);
    const router = new ethers.Contract(PANCAKESWAP_V2_ROUTER, ROUTER_SWAP_ABI, provider);
    const path = pancakeSwapPath(quote.fromTokenAddress, quote.toTokenAddress);
    const amountIn = BigInt(quote.amountIn);
    const amountOutMin = BigInt(quote.minReceive);
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 20 * 60);
    const fromNative =
      !quote.fromTokenAddress || quote.fromTokenAddress.toLowerCase() === NATIVE_SENTINEL.toLowerCase();
    const toNative =
      !quote.toTokenAddress || quote.toTokenAddress.toLowerCase() === NATIVE_SENTINEL.toLowerCase();
    let populated: ethers.TransactionRequest;
    if (fromNative) {
      populated = await router.swapExactETHForTokens.populateTransaction(amountOutMin, path, fromAddress, deadline, {
        value: amountIn,
      });
    } else if (toNative) {
      populated = await router.swapExactTokensForETH.populateTransaction(
        amountIn,
        amountOutMin,
        path,
        fromAddress,
        deadline,
      );
    } else {
      populated = await router.swapExactTokensForTokens.populateTransaction(
        amountIn,
        amountOutMin,
        path,
        fromAddress,
        deadline,
      );
    }
    const feeData = await provider.getFeeData();
    const gasPrice = feeData.gasPrice ?? feeData.maxFeePerGas ?? 0n;
    let gasLimit: bigint;
    let fallback = false;
    try {
      gasLimit = await provider.estimateGas({ ...populated, from: fromAddress });
    } catch {
      // Simulation reverted — almost always the missing router
      // allowance for a token-in swap (see header). Price from a
      // fixed budget: a token approval (~60k) + the swap (~250k),
      // or the swap alone for native-in. Conservative on purpose:
      // over-estimating the fee is honest, under-estimating strands
      // the user at signing.
      gasLimit = fromNative ? 200_000n : 310_000n;
      fallback = true;
    }
    if (gasPrice === 0n) return null;
    const feeRaw = gasLimit * gasPrice;
    // Gas is priced in wei, always 18 decimals — never nativeDecimals.
    const feeNative = ethers.formatUnits(feeRaw, EVM_NATIVE_RPC_DECIMALS);
    return {
      feeNative,
      feeUsd: nativePriceUsd !== null ? Number(feeNative) * nativePriceUsd : null,
      gasLimit,
      fallback,
    };
  } catch {
    return null;
  }
}

async function executePancakeSwap(
  signer: ethers.Signer,
  fromAddress: string,
  quote: SwapQuote,
  amountIn: bigint,
  amountOutMin: bigint,
  deadline: bigint,
  fromNative: boolean,
  toNative: boolean,
  meta?: SwapRecordMeta,
): Promise<SwapExecutionResult> {
  const router = new ethers.Contract(PANCAKESWAP_V2_ROUTER, ROUTER_SWAP_ABI, signer);
  const path = pancakeSwapPath(quote.fromTokenAddress, quote.toTokenAddress);
  let approveHash: string | null = null;
  let tx: ethers.TransactionResponse;
  if (fromNative) {
    // BNB -> token: value is the amount, no approval needed.
    tx = (await router.swapExactETHForTokens(amountOutMin, path, fromAddress, deadline, {
      value: amountIn,
    })) as ethers.TransactionResponse;
  } else {
    // Token -> ... : approve the router first, only when short.
    const token = new ethers.Contract(quote.fromTokenAddress, ERC20_ALLOWANCE_ABI, signer);
    const allowance = (await token.allowance(fromAddress, PANCAKESWAP_V2_ROUTER)) as bigint;
    if (allowance < amountIn) {
      const approveTx = (await token.approve(PANCAKESWAP_V2_ROUTER, amountIn)) as ethers.TransactionResponse;
      // The approve was broadcast — record it before waiting for mining.
      await recordBroadcastTx({
        hash: approveTx.hash,
        chain: quote.chainId,
        wallet: fromAddress,
        type: 'approve',
        tokenSymbol: meta?.fromSymbol ?? '',
        tokenAddress: quote.fromTokenAddress || null,
        amount: meta?.amountInHuman ?? '',
        amountRaw: amountIn.toString(),
        from: fromAddress,
        to: PANCAKESWAP_V2_ROUTER,
        timestamp: Date.now(),
      });
      const approveReceipt = await waitForReceipt(
        approveTx,
        'The approval did not go through — nothing was swapped. Try again.',
      );
      approveHash = approveReceipt?.hash ?? approveTx.hash;
    }
    if (toNative) {
      tx = (await router.swapExactTokensForETH(amountIn, amountOutMin, path, fromAddress, deadline)) as ethers.TransactionResponse;
    } else {
      tx = (await router.swapExactTokensForTokens(amountIn, amountOutMin, path, fromAddress, deadline)) as ethers.TransactionResponse;
    }
  }
  // The swap was broadcast — record it on the token spent (amountIn is
  // exact on-chain; the amount received is only a quote until mined).
  await recordBroadcastTx({
    hash: tx.hash,
    chain: quote.chainId,
    wallet: fromAddress,
    type: 'swap',
    tokenSymbol: meta?.fromSymbol ?? '',
    tokenAddress: fromNative ? null : quote.fromTokenAddress || null,
    amount: meta?.amountInHuman ?? '',
    amountRaw: amountIn.toString(),
    from: fromAddress,
    to: PANCAKESWAP_V2_ROUTER,
    timestamp: Date.now(),
  });
  // A mined-but-reverted swap is a failure, even though there is a
  // hash — waitForReceipt throws the plain message for it (ethers v6
  // wait() throws before returning a status-0 receipt; see signing.ts).
  const receipt = await waitForReceipt(tx, 'The swap did not go through — nothing was swapped. Try again.');
  return { hash: receipt?.hash ?? tx.hash, blockNumber: receipt?.blockNumber ?? null, approveHash };
}

/** 1inch Swap API v6 /swap: the API builds the unsigned tx; the user signs it. */
async function executeOneInchSwap(
  signer: ethers.Signer,
  fromAddress: string,
  quote: SwapQuote,
  amountIn: bigint,
  chainIdNum: number,
  meta?: SwapRecordMeta,
): Promise<SwapExecutionResult> {
  const apiKey = getOneInchApiKey();
  if (!apiKey) {
    throw new SwapExecutionUnavailableError(
      'Swap execution is unavailable on this chain. No swap was made.',
    );
  }
  const url =
    `https://api.1inch.dev/swap/v6.0/${chainIdNum}/swap` +
    `?src=${encodeURIComponent(quote.fromTokenAddress || NATIVE_SENTINEL)}` +
    `&dst=${encodeURIComponent(quote.toTokenAddress || NATIVE_SENTINEL)}` +
    `&amount=${amountIn.toString()}&from=${fromAddress}&slippage=${quote.slippageBps / 100}&receiver=${fromAddress}`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Authorization: `Bearer ${apiKey}` } });
    if (!res.ok) {
      throw new SwapExecutionUnavailableError('The swap could not be completed. No swap was made.');
    }
    const json = await res.json();
    const txData = json?.tx;
    if (!txData?.to || typeof txData.data !== 'string') {
      throw new SwapExecutionUnavailableError('The swap could not be completed. No swap was made.');
    }
    const sent = await signer.sendTransaction({
      to: txData.to as string,
      data: txData.data as string,
      value: txData.value ? BigInt(txData.value as string) : 0n,
    });
    // The 1inch swap was broadcast — record it on the token spent.
    // (1inch handles any needed approval inside its own tx when the
    // allowance is set, so there is no separate approve tx to record.)
    const fromNative1inch =
      !quote.fromTokenAddress || quote.fromTokenAddress.toLowerCase() === NATIVE_SENTINEL.toLowerCase();
    await recordBroadcastTx({
      hash: sent.hash,
      chain: quote.chainId,
      wallet: fromAddress,
      type: 'swap',
      tokenSymbol: meta?.fromSymbol ?? '',
      tokenAddress: fromNative1inch ? null : quote.fromTokenAddress || null,
      amount: meta?.amountInHuman ?? '',
      amountRaw: amountIn.toString(),
      from: fromAddress,
      to: txData.to as string,
      timestamp: Date.now(),
    });
    const receipt = await waitForReceipt(sent, 'The swap did not go through — nothing was swapped. Try again.');
    return { hash: receipt?.hash ?? sent.hash, blockNumber: receipt?.blockNumber ?? null, approveHash: null };
  } finally {
    clearTimeout(t);
  }
}
