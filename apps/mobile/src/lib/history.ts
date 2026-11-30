/**
 * LIVE transaction history — real explorer / RPC data for the actual
 * wallet address. No placeholder transactions, no sample history.
 * NEVER asks the user for a key: every path below works with no key
 * at all, and no shared/hardcoded API key is shipped in the app.
 *
 * Sources, in order, for EVM chains:
 *  1. Blockscout v2 API (keyless) — Arc Mainnet (its explorer IS
 *     Blockscout), Ethereum (eth.blockscout.com) and
 *     Base (base.blockscout.com). Token transfers AND native
 *     transactions from /api/v2/addresses/{addr}/. Verified live
 *     2026-11-28: eth.blockscout.com returned real token-transfers
 *     and transactions for a known-active address, no key.
 *  2. Etherscan-family APIs (BscScan / Etherscan / BaseScan /
 *     PolygonScan) — ONLY when a key is already set (bundled
 *     EXPO_PUBLIC_EXPLORER_API_KEY or a key saved on-device in
 *     Settings). Optional enhancement: fuller coverage, including
 *     native transfers. Never required, never requested.
 *  3. Public-RPC eth_getLogs scan (keyless) — wallet-centric
 *     Transfer events: two topic-filtered queries per page (transfers
 *     FROM the wallet, transfers TO it), with NO contract-address
 *     filter, so a transfer of ANY token is found — a token the wallet
 *     no longer holds, a burned token, a token never imported, a token
 *     the admin registry deleted. Verified live 2026-11-29 on Arc
 *     Mainnet: this found the wallet's real Nov 28 burn (1,000,000 old
 *     STX to the dead address), the 1B live-STX mint and the 1M old-STX
 *     mint — none of which the old scan could see, because it only
 *     scanned the wallet's CURRENT token list (which drops a burned
 *     token) and only walked 120,000 blocks back (~17h on Arc), while
 *     the burn sits 155,697 blocks back. Pages are 5,000 blocks (the
 *     Arc RPC refuses 10,000-block ranges with -32012), fetched 5
 *     pages at a time, up to 500,000 blocks back (~3 days on Arc).
 *     Honest limits: only token transfers (native sends leave no log,
 *     and on Arc the native asset IS USDC — live evidence 2026-11-29
 *     found NO USDC Transfer log for the wallet in 1.5M blocks
 *     (~8.7 days) despite a $1.19 USDC balance, so a plain native
 *     USDC send may not emit a Transfer event at all; only Blockscout,
 *     currently challenge-blocked, would show it), and only as far
 *     back as the page cap reaches; public nodes rate-limit this hard
 *     (bsc-dataseed refused even 10-block scans from the dev VM on
 *     2026-11-28, so the page size halves on limit errors and the scan
 *     degrades to an error, never to invented data). Etherscan-family
 *     APIs WITHOUT a key were verified dead the same day
 *     (Missing/Invalid API Key on ETH / Polygon; "Free API access is
 *     not supported for this chain" on BNB / Base), and no public
 *     Blockscout exists for BNB or Polygon — so the log scan is the
 *     only keyless BNB/Polygon path.
 *
 * Restored 2026-11-27: all chains active again (Arc + BNB scope-down reversed).
 *
 * Dust/spam: zero-value transfers and unsolicited tokens are flagged
 * isSpam and hidden by default (filterHistory with showDust=false).
 */
import { getChain, getChainDisplayName, type ChainConfig } from './chains';
import { fetchSolanaHistory } from './solana';
import { fetchDexScreenerToken } from './prices';
import { kvGet, kvSet } from './storage';
import { DEFAULT_HISTORY_SETTINGS, type HistorySettings } from './adminSync';
import { listLocalTxs, listLocalTxsForChain, type LocalTxRecord, type LocalTxType } from './localHistory';

export type TxKind = 'sent' | 'received' | 'swap' | 'lock' | 'unlock' | 'autosell' | 'break' | 'claim' | 'approve' | 'other';
export type TxStatus = 'confirmed' | 'pending' | 'failed' | 'unknown';

export interface TxRecord {
  id: string; // tx hash
  hash: string;
  kind: TxKind;
  token: string;
  /** Token contract address, or null for the chain's native asset.
   *  Drives the row's logo (see the History screen). Absent on rows
   *  built before this field existed — the screen treats a missing
   *  address as "no logo", never as an error. */
  tokenAddress?: string | null;
  amount: number; // token units (float, display only)
  amountRaw: string;
  usd: number | null; // null when no live price was available
  counterparty?: string;
  note?: string;
  at: number; // epoch ms
  status: TxStatus;
  isSpam: boolean;
  chainId: string;
  blockNumber: number | null;
}

export interface HistoryResult {
  chain: ChainConfig;
  address: string;
  txs: TxRecord[];
  status: 'ok' | 'error';
  error: string | null;
  /** Plain-language note when past activity could only be partly
   *  loaded (e.g. the on-chain source was unreachable, so only the
   *  app's own recent activity is shown). Null when fully loaded.
   *  Never a raw error — the screen shows this as-is. */
  notice: string | null;
  updatedAt: number;
}

const EXPLORER_CHAIN_IDS: Record<string, number> = {
  ethereum: 1,
  bnb: 56,
  base: 8453,
  polygon: 137,
};

/** Chains whose explorer is Blockscout — its v2 API needs no key. */
const BLOCKSCOUT_CHAIN_IDS = new Set(['arc-mainnet']);

/** Public Blockscout v2 instances for non-Arc chains (keyless, no
 *  account). eth.blockscout.com verified live 2026-11-28 (real
 *  token-transfers + transactions, no key). base.blockscout.com
 *  exists but Cloudflare-challenges datacentre IPs (403 from the dev
 *  VM); it is tried best-effort and falls through to the RPC log
 *  scan when challenged. No public Blockscout exists for BNB or
 *  Polygon (bsc.blockscout.com 404, polygon.blockscout.com
 *  unreachable, both checked 2026-11-28). */
const BLOCKSCOUT_BASES: Record<string, string> = {
  ethereum: 'https://eth.blockscout.com',
  base: 'https://base.blockscout.com',
};

/** Blockscout v2 base for this chain, or null when no public
 *  Blockscout instance covers it. Arc chains use their own
 *  explorer URL (which IS Blockscout). */
function blockscoutBaseFor(chain: ChainConfig): string | null {
  if (BLOCKSCOUT_CHAIN_IDS.has(chain.id)) return chain.explorerUrl.replace(/\/$/, '');
  return BLOCKSCOUT_BASES[chain.id] ?? null;
}

/** Blockscout v2 address fields are { hash } objects (or a plain string). */
function bsAddress(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && typeof (v as { hash?: unknown }).hash === 'string') {
    return (v as { hash: string }).hash;
  }
  return '';
}

interface BlockscoutTokenTransfer {
  block_number?: number;
  from?: unknown;
  to?: unknown;
  timestamp?: string;
  token?: { symbol?: string; decimals?: string | number; name?: string; address?: unknown };
  total?: { value?: string };
  transaction_hash?: string;
}

interface BlockscoutTx {
  hash?: string;
  block_number?: number;
  from?: unknown;
  to?: unknown;
  value?: string;
  timestamp?: string;
  status?: string;
}

function mapBlockscoutTransfer(raw: BlockscoutTokenTransfer, chain: ChainConfig, address: string): TxRecord | null {
  const hash = raw.transaction_hash ?? '';
  const value = raw.total?.value ?? '0';
  const decimals = Number(raw.token?.decimals ?? 18);
  const amount = Number(value) / 10 ** decimals;
  if (!hash || !Number.isFinite(amount)) return null;
  const from = bsAddress(raw.from).toLowerCase();
  const me = address.toLowerCase();
  const kind: TxKind = from === me ? 'sent' : 'received';
  const rec: TxRecord = {
    id: `${hash}:${raw.token?.symbol ?? 'token'}`,
    hash,
    kind,
    token: raw.token?.symbol ?? chain.nativeSymbol,
    tokenAddress: bsAddress(raw.token?.address) || null,
    amount,
    amountRaw: value,
    usd: null,
    counterparty: kind === 'sent' ? bsAddress(raw.to) : bsAddress(raw.from),
    at: raw.timestamp ? Date.parse(raw.timestamp) : 0,
    status: 'confirmed',
    isSpam: false,
    chainId: chain.id,
    blockNumber: Number(raw.block_number) || null,
  };
  rec.isSpam = isDustOrSpam(rec);
  return rec;
}

function mapBlockscoutTx(raw: BlockscoutTx, chain: ChainConfig, address: string): TxRecord | null {
  const hash = raw.hash ?? '';
  const value = raw.value ?? '0';
  // Native value is always wei (18 decimals) — see EVM_NATIVE_RPC_DECIMALS.
  const amount = Number(value) / 10 ** 18;
  if (!hash || !Number.isFinite(amount) || amount === 0) return null;
  const from = bsAddress(raw.from).toLowerCase();
  const me = address.toLowerCase();
  const kind: TxKind = from === me ? 'sent' : 'received';
  const rec: TxRecord = {
    id: hash,
    hash,
    kind,
    token: chain.nativeSymbol,
    tokenAddress: null,
    amount,
    amountRaw: value,
    usd: null,
    counterparty: kind === 'sent' ? bsAddress(raw.to) : bsAddress(raw.from),
    at: raw.timestamp ? Date.parse(raw.timestamp) : 0,
    status: raw.status === 'ok' ? 'confirmed' : 'failed',
    isSpam: false,
    chainId: chain.id,
    blockNumber: Number(raw.block_number) || null,
  };
  rec.isSpam = isDustOrSpam(rec);
  return rec;
}

/** Keyless Blockscout v2 history. Token transfers and native
 *  transactions are fetched INDEPENDENTLY: if one endpoint is
 *  unreachable (or answers with a challenge page instead of JSON —
 *  Arc's explorer does this from some networks), the other still
 *  returns its rows instead of the whole source failing. A tx that
 *  appears in both (Arc's native USDC is also its ERC-20 view) is
 *  kept once, as the token transfer. Throws only when BOTH fail. */
async function fetchBlockscoutHistory(chain: ChainConfig, address: string, baseUrl?: string): Promise<{ txs: TxRecord[]; partial: boolean }> {
  const base = (baseUrl ?? chain.explorerUrl).replace(/\/$/, '');
  const readEndpoint = async (url: string): Promise<unknown> => {
    const res = await fetchWithTimeout(url);
    if (!res.ok) throw new Error(`Blockscout returned HTTP ${res.status}.`);
    return res.json();
  };
  const [ttSettled, txSettled] = await Promise.allSettled([
    readEndpoint(`${base}/api/v2/addresses/${address}/token-transfers?type=ERC-20`),
    readEndpoint(`${base}/api/v2/addresses/${address}/transactions`),
  ]);
  if (ttSettled.status === 'rejected' && txSettled.status === 'rejected') {
    throw new Error('Blockscout history is unreachable right now.');
  }
  const out: TxRecord[] = [];
  const seen = new Set<string>();
  const ttJson = ttSettled.status === 'fulfilled' ? (ttSettled.value as { items?: unknown[] }) : null;
  for (const item of (ttJson?.items ?? []) as BlockscoutTokenTransfer[]) {
    const rec = mapBlockscoutTransfer(item, chain, address);
    if (rec) {
      out.push(rec);
      seen.add(rec.hash);
    }
  }
  const txJson = txSettled.status === 'fulfilled' ? (txSettled.value as { items?: unknown[] }) : null;
  for (const item of (txJson?.items ?? []) as BlockscoutTx[]) {
    const rec = mapBlockscoutTx(item, chain, address);
    if (rec && !seen.has(rec.hash)) out.push(rec);
  }
  out.sort((a, b) => b.at - a.at);
  return { txs: out, partial: ttSettled.status === 'rejected' || txSettled.status === 'rejected' };
}

export function getExplorerApiKey(): string | null {
  const v =
    typeof process !== 'undefined'
      ? (process.env as Record<string, string | undefined>).EXPO_PUBLIC_EXPLORER_API_KEY
      : undefined;
  return v && v.length > 0 ? v : null;
}

/** On-device storage key for a user-saved Etherscan API key (Settings
 *  writes it, getExplorerApiKeyAsync reads it). The key never leaves
 *  the device and is never logged. */
export const EXPLORER_API_KEY_STORAGE_KEY = 'stelix_explorer_api_key_v1';

/** The explorer key, wherever it lives: the bundled
 *  EXPO_PUBLIC_EXPLORER_API_KEY wins, then a key saved on-device in
 *  Settings, then null. A stored key unlocks history on BNB, Base,
 *  Ethereum and Polygon without a rebuild. */
export async function getExplorerApiKeyAsync(): Promise<string | null> {
  const env = getExplorerApiKey();
  if (env) return env;
  try {
    const stored = await kvGet(EXPLORER_API_KEY_STORAGE_KEY);
    const trimmed = stored?.trim();
    return trimmed ? trimmed : null;
  } catch {
    return null;
  }
}

async function fetchWithTimeout(url: string, ms = 10_000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

interface ExplorerTx {
  hash: string;
  from: string;
  to: string;
  value: string;
  contractAddress?: string;
  tokenSymbol?: string;
  tokenName?: string;
  tokenDecimal?: string;
  timeStamp: string;
  blockNumber: string;
  isError?: string;
  txreceipt_status?: string;
}

/** Dust/spam heuristic (labelled, not a security verdict):
 *  - zero-value transfer, or
 *  - token symbol that looks like an unsolicited airdrop (contains $,
 *    "FREE", "AIRDROP", a URL, or is empty) with no USD value.
 *  Real transfers of real tokens are never flagged by this alone. */
export function isDustOrSpam(tx: Pick<TxRecord, 'amount' | 'usd' | 'token'>): boolean {
  if (tx.amount === 0) return true;
  if (tx.usd !== null && tx.usd < 0.01 && /(\$|FREE|AIRDROP|http|www\.|\.com)/i.test(tx.token)) return true;
  if (/(\$|FREE|AIRDROP|http|www\.|\.com)/i.test(tx.token) && (tx.usd === null || tx.usd === 0)) return true;
  return false;
}

/** Hide dust/spam by default; showDust=true reveals them. */
export function filterHistory(txs: TxRecord[], opts?: { showDust?: boolean }): TxRecord[] {
  if (opts?.showDust) return txs;
  return txs.filter((t) => !t.isSpam);
}

/* ------------------------------------------------------------------ */
/* Local-ledger merge (Phase B).                                      */
/*                                                                    */
/* Transactions the app itself broadcast are recorded in the local    */
/* ledger (lib/localHistory.ts) at signing time, so History can show  */
/* them immediately — including pendings and native sends the         */
/* on-chain sources cannot see yet (or, on BNB/Polygon, at all).     */
/* The merge is: local records FIRST (newest first), then on-chain    */
/* rows, deduped by transaction hash (case-insensitive). A hash in    */
/* both sources appears ONCE, with the local record winning — it      */
/* carries the app-known type, amount and live status. On-chain       */
/* rows are still kept: they carry incoming transfers and any         */
/* pre-ledger history the local store never saw.                      */
/* ------------------------------------------------------------------ */

const LOCAL_KIND_MAP: Record<LocalTxType, TxKind> = {
  send: 'sent',
  swap: 'swap',
  lock: 'lock',
  unlock: 'unlock',
  break: 'break',
  claim: 'claim',
  approve: 'approve',
  // A bridge burn is shown as 'other' — same as the bridge screen's
  // own History entry (app/(tabs)/bridge.tsx), which carries the detail.
  bridge: 'other',
  other: 'other',
};

/** One local ledger record as a History row. Own transactions are
 *  never spam, and the counterparty is the destination address. */
export function localTxToTxRecord(local: LocalTxRecord): TxRecord {
  const amount = Number(local.amount);
  return {
    id: local.hash,
    hash: local.hash,
    kind: LOCAL_KIND_MAP[local.type] ?? 'other',
    token: local.tokenSymbol,
    tokenAddress: local.tokenAddress,
    amount: Number.isFinite(amount) ? amount : 0,
    amountRaw: local.amountRaw,
    usd: null,
    counterparty: local.to,
    at: local.timestamp,
    status: local.status,
    isSpam: false,
    chainId: local.chain,
    blockNumber: local.blockNumber,
  };
}

/** Local records first (newest first), then on-chain rows whose hash
 *  is not already covered by a local record. */
export function mergeHistoryTxs(local: LocalTxRecord[], onChain: TxRecord[]): TxRecord[] {
  const locals = [...local].sort((a, b) => b.timestamp - a.timestamp).map(localTxToTxRecord);
  const seen = new Set(locals.map((r) => r.hash.toLowerCase()));
  const merged = [...locals, ...onChain.filter((t) => !seen.has(t.hash.toLowerCase()))];
  // Newest first across BOTH sources: a local record must not outrank
  // a newer on-chain row just because it came from the local ledger.
  // The sort is stable, so equal timestamps keep local rows first.
  merged.sort((a, b) => b.at - a.at);
  return merged;
}

/** Row-state label + tone for the History screen (and the tx detail
 *  pill). Confirmed rows show their date; pending / failed / unknown
 *  rows show this label instead, so a dropped tx never reads as
 *  pending forever. */
export type TxStatusTone = 'ok' | 'wait' | 'bad' | 'muted';

export function historyRowStatus(status: TxStatus): { label: string; tone: TxStatusTone } {
  switch (status) {
    case 'pending':
      return { label: 'Pending', tone: 'wait' };
    case 'failed':
      return { label: 'Failed', tone: 'bad' };
    case 'unknown':
      return { label: 'Unknown', tone: 'muted' };
    default:
      return { label: 'Confirmed', tone: 'ok' };
  }
}

function mapExplorerTx(raw: ExplorerTx, chain: ChainConfig, address: string): TxRecord {
  const decimals = Number(raw.tokenDecimal ?? 18);
  const amountRaw = raw.value ?? '0';
  const amount = Number(amountRaw) / 10 ** decimals;
  const from = (raw.from ?? '').toLowerCase();
  const me = address.toLowerCase();
  const kind: TxKind = from === me ? 'sent' : 'received';
  const failed = raw.isError === '1' || raw.txreceipt_status === '0';
  const rec: TxRecord = {
    id: raw.hash,
    hash: raw.hash,
    kind,
    token: raw.tokenSymbol ?? chain.nativeSymbol,
    tokenAddress: raw.contractAddress ?? null,
    amount: Number.isFinite(amount) ? amount : 0,
    amountRaw,
    usd: null, // priced by the caller/store when a live price exists
    counterparty: kind === 'sent' ? raw.to : raw.from,
    at: Number(raw.timeStamp) * 1000,
    status: failed ? 'failed' : 'confirmed',
    isSpam: false,
    chainId: chain.id,
    blockNumber: Number(raw.blockNumber) || null,
  };
  rec.isSpam = isDustOrSpam(rec);
  return rec;
}

/* ------------------------------------------------------------------ */
/* Keyless public-RPC Transfer-log scan (all EVM chains, fallback    */
/* when the explorer sources are unreachable — on Arc Mainnet this   */
/* is the ONLY working on-chain source: explorer.arc.io answers     */
/* every API call with a Cloudflare challenge page, verified live    */
/* 2026-11-29, token-transfers 403 + transactions timeout + the      */
/* Etherscan-compatible /api endpoint challenged too).               */
/*                                                                    */
/* Wallet-centric, NOT contract-centric: two topic-filtered          */
/* eth_getLogs queries per block page — transfers FROM the wallet     */
/* (topics[1] = the wallet) and transfers TO it (topics[2] = the    */
/* wallet) — with NO contract-address filter. A transfer of ANY      */
/* token is therefore found, including a token the wallet no longer  */
/* holds, a burned token, a token never imported, and a token the    */
/* admin registry deleted. The old scan filtered by the wallet's     */
/* CURRENT token list, so the Nov 28 old-STX burn (1,000,000 STX    */
/* to the dead address) was invisible twice over: the burned token   */
/* had already been dropped from the list (zero-balance discovered   */
/* rows are pruned), and the scan only walked 120,000 blocks back   */
/* while the burn sits 155,697 blocks back.                          */
/*                                                                    */
/* Pages are 5,000 blocks — the Arc RPC refuses 10,000-block ranges  */
/* with -32012 "requested range too large" (verified live            */
/* 2026-11-29: 8,000 works, 10,000 fails) — fetched 5 pages at a    */
/* time, up to 500,000 blocks back (~3 days on Arc at ~0.5s/block,  */
/* ~2 days on 12s chains). The walk stops early once maxTxs rows    */
/* are found, so a wallet WITH activity pays only for the pages     */
/* down to its oldest shown row; a wallet with NO activity walks    */
/* the whole budget once and then answers from the on-device cache. */
/* Only token transfers are visible this way — native coin sends    */
/* leave no log. Public nodes rate-limit eth_getLogs hard, so the   */
/* page size halves on a limit error (5000 -> 100 blocks) instead   */
/* of failing outright. A batch that fails for another reason       */
/* (timeout, network) is retried once, then the walk returns the    */
/* rows found so far — a slow connection shows real history instead */
/* of an empty error screen. Only a failure before any row is found */
/* still throws.                                                     */
/* ------------------------------------------------------------------ */

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const SYMBOL_SELECTOR = '0x95d89b41'; // symbol()
const DECIMALS_SELECTOR = '0x313ce567'; // decimals()

/** Block range of one log-scan page. 5,000: the Arc RPC answers
 *  8,000-block ranges but refuses 10,000 (-32012), so 5,000 leaves
 *  headroom for busier ranges and other chains' nodes. */
const RPC_LOG_PAGE_BLOCKS = 5000;
/** Pages walked at most: 100 x 5,000 = 500,000 blocks back. The old
 *  cap (60 x 2,000 = 120,000) stopped ~17h back on Arc and missed
 *  the wallet's Nov 28 activity, 155,697+ blocks back. */
const RPC_LOG_MAX_PAGES = 100;
/** Pages fetched concurrently per batch: 5 pages x 2 direction
 *  queries = 10 RPC calls in flight. */
const RPC_LOG_PAGE_BATCH = 5;

/** An address as a 32-byte log topic (12 zero bytes + 20 address
 *  bytes), the form eth_getLogs filters on. */
function padTopicAddress(address: string): string {
  return `0x${'0'.repeat(24)}${address.slice(2).toLowerCase()}`;
}

interface RpcLog {
  address: string;
  blockNumber: string;
  data: string;
  transactionHash: string;
  logIndex: string;
  topics: string[];
}

/** Single JSON-RPC call, tried against each endpoint in `rpcUrls` in
 *  order until one answers — the admin-managed nodes are the failover
 *  list (see resolveHistoryRpcUrls), so one dead or refusing node
 *  never kills the whole scan. Throws an Error whose message carries
 *  the LAST node's error code (e.g. -32005 limit exceeded) when every
 *  endpoint fails. 30s abort per endpoint: the log scan walks up to
 *  100 pages over slow mobile links, and a 15s abort killed the whole
 *  scan on a single slow batch (2026-11-29) — History showed an empty
 *  error screen on a wallet with real on-chain activity. */
async function rpcCall(rpcUrls: string | string[], method: string, params: unknown[]): Promise<unknown> {
  const urls = (Array.isArray(rpcUrls) ? rpcUrls : [rpcUrls]).filter((u) => typeof u === 'string' && u !== '');
  let lastError: unknown = null;
  for (const rpcUrl of urls.length > 0 ? urls : ['']) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 30_000);
    try {
      const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`RPC returned HTTP ${res.status}.`);
      const json = await res.json();
      if (json?.error) {
        const code = typeof json.error.code === 'number' ? json.error.code : '?';
        throw new Error(`RPC ${method} failed (${code}): ${json.error.message ?? 'unknown error'}`);
      }
      if (!('result' in (json ?? {}))) throw new Error(`RPC ${method} returned no result.`);
      return json.result;
    } catch (e) {
      lastError = e;
    } finally {
      clearTimeout(t);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`RPC ${method} failed.`);
}

function isRpcLimitError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /-32005|-32011|-32012|limit exceeded|request limit|range too large/i.test(msg);
}

function hexToUtf8(hex: string): string {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  let out = '';
  for (let i = 0; i + 1 < clean.length; i += 2) {
    const code = parseInt(clean.slice(i, i + 2), 16);
    if (code === 0) continue;
    if (code < 0x80) out += String.fromCharCode(code);
  }
  return out;
}

/** Decode an ABI-encoded string return (dynamic string, or a bytes32
 *  symbol from older tokens). Returns null when undecodable. */
function decodeAbiString(hex: string): string | null {
  const clean = (hex.startsWith('0x') ? hex.slice(2) : hex).toLowerCase();
  if (clean.length < 64) return null;
  const offset = parseInt(clean.slice(0, 64), 16);
  if (offset === 32 && clean.length >= 128) {
    const len = parseInt(clean.slice(64, 128), 16);
    if (!Number.isFinite(len) || len <= 0 || len > 256) return null;
    return hexToUtf8(`0x${clean.slice(128, 128 + len * 2)}`) || null;
  }
  const asBytes32 = hexToUtf8(`0x${clean.slice(0, 64)}`).trim();
  return asBytes32 || null;
}

function decodeUint(hex: string): number | null {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (!clean) return null;
  try {
    const n = Number(BigInt(`0x${clean}`));
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

interface TokenMeta {
  symbol: string;
  decimals: number;
}

/** symbol()/decimals() for one token contract, read on-chain.
 *  Falls back to DexScreener for the symbol and 18 decimals so one
 *  unreadable contract never kills the whole scan. `rpcUrls` is the
 *  ordered failover list for the scan (see resolveHistoryRpcUrls). */
async function fetchTokenMeta(chain: ChainConfig, tokenAddress: string, rpcUrls?: string[]): Promise<TokenMeta> {
  const rpc = rpcUrls ?? [chain.rpcUrl];
  const fallbackSymbol = `${tokenAddress.slice(0, 6)}…${tokenAddress.slice(-4)}`;
  let symbol: string | null = null;
  let decimals: number | null = null;
  try {
    const [symRes, decRes] = await Promise.all([
      rpcCall(rpc, 'eth_call', [{ to: tokenAddress, data: SYMBOL_SELECTOR }, 'latest']),
      rpcCall(rpc, 'eth_call', [{ to: tokenAddress, data: DECIMALS_SELECTOR }, 'latest']),
    ]);
    symbol = typeof symRes === 'string' ? decodeAbiString(symRes) : null;
    decimals = typeof decRes === 'string' ? decodeUint(decRes) : null;
  } catch {
    // Fall through to the DexScreener fallback below.
  }
  if (!symbol) {
    try {
      const ds = await fetchDexScreenerToken(chain.id, tokenAddress);
      symbol = ds?.symbol ?? null;
    } catch {
      symbol = null;
    }
  }
  return { symbol: symbol ?? fallbackSymbol, decimals: decimals ?? 18 };
}

async function fetchBlockTimeMs(
  chain: ChainConfig,
  blockNumberHex: string,
  cache: Map<string, number>,
  rpcUrls?: string[],
): Promise<number> {
  const cached = cache.get(blockNumberHex);
  if (cached !== undefined) return cached;
  try {
    const block = (await rpcCall(rpcUrls ?? [chain.rpcUrl], 'eth_getBlockByNumber', [blockNumberHex, false])) as {
      timestamp?: string;
    } | null;
    const ms = block?.timestamp ? parseInt(block.timestamp, 16) * 1000 : 0;
    cache.set(blockNumberHex, ms);
    return ms;
  } catch {
    cache.set(blockNumberHex, 0);
    return 0;
  }
}

function topicAddress(topic: string): string {
  return `0x${topic.slice(-40)}`.toLowerCase();
}

/** Keyless token-transfer history from the public RPC: Transfer logs
 *  involving the wallet (sender OR receiver), for ANY token contract,
 *  newest first. `tokenAddresses` is retained so existing callers
 *  keep compiling, but the scan no longer filters by it — the
 *  wallet-centric topic filter finds transfers of tokens the caller
 *  never named (burned, sold-out, never imported). `rpcUrls` is the
 *  ordered failover list (admin nodes first — see
 *  resolveHistoryRpcUrls); every call tries each endpoint in order
 *  until one answers. Only token transfers are visible this way —
 *  native coin sends leave no log. Throws when every RPC refuses log
 *  queries, so the caller can report the failure instead of showing
 *  an empty list as if it were fact. */
export async function fetchRpcLogHistory(
  chain: ChainConfig,
  address: string,
  opts?: {
    tokenAddresses?: string[];
    maxTxs?: number;
    /** Legacy single endpoint (Chain Manager). Prefer `rpcUrls`. */
    rpcUrl?: string;
    /** Ordered failover list (admin nodes first — see
     *  resolveHistoryRpcUrls). Defaults to the chain's built-in RPCs. */
    rpcUrls?: string[];
    /** Incremental scan: only blocks at or above this block are
     *  scanned (the caller already holds everything older in its
     *  on-device cache). The walk stops at this block instead of
     *  walking the whole 500,000-block budget every time. */
    sinceBlock?: number;
  },
): Promise<TxRecord[]> {
  const rpcUrls =
    opts?.rpcUrls && opts.rpcUrls.length > 0
      ? opts.rpcUrls
      : opts?.rpcUrl
        ? [opts.rpcUrl]
        : chain.rpcUrls && chain.rpcUrls.length > 0
          ? chain.rpcUrls
          : [chain.rpcUrl];
  const sinceBlock = opts?.sinceBlock !== undefined && Number.isFinite(opts.sinceBlock) ? Math.max(0, Math.trunc(opts.sinceBlock)) : undefined;
  const me = address.toLowerCase();
  const meTopic = padTopicAddress(address);
  const latestHex = (await rpcCall(rpcUrls, 'eth_blockNumber', [])) as string;
  let toBlock = parseInt(latestHex, 16);
  if (!Number.isFinite(toBlock) || toBlock <= 0) throw new Error('RPC returned no latest block.');
  const maxTxs = opts?.maxTxs ?? 50;
  const out: TxRecord[] = [];
  const seen = new Set<string>();
  const metaCache = new Map<string, TokenMeta>();
  const timeCache = new Map<string, number>();
  let pageSize = RPC_LOG_PAGE_BLOCKS;
  let pages = 0;
  while (out.length < maxTxs && pages < RPC_LOG_MAX_PAGES && toBlock > 0 && (sinceBlock === undefined || toBlock >= sinceBlock)) {
    // One batch of pages, newest first, fetched concurrently. The
    // batch is recomputed from toBlock after a halved page size, so
    // a limit error never skips a range — it just re-scans it finer.
    const batch: { fromBlock: number; toBlock: number }[] = [];
    let cursor = toBlock;
    for (let i = 0; i < RPC_LOG_PAGE_BATCH && pages + batch.length < RPC_LOG_MAX_PAGES && cursor > 0 && (sinceBlock === undefined || cursor >= sinceBlock); i++) {
      const fromBlock = Math.max(sinceBlock ?? 0, cursor - pageSize + 1);
      batch.push({ fromBlock, toBlock: cursor });
      cursor = fromBlock - 1;
    }
    if (batch.length === 0) break;
    const hexRange = (fromBlock: number, tb: number): { fromBlock: string; toBlock: string } => ({
      fromBlock: `0x${fromBlock.toString(16)}`,
      toBlock: `0x${tb.toString(16)}`,
    });
    let batchLogs: RpcLog[][];
    // One batch, fetched as a unit. A slow connection must not turn
    // real history into an empty error screen: a batch that fails for
    // a reason other than a limit error (timeout, network) gets one
    // retry, and if that fails too the walk stops and returns the rows
    // found so far. Only when nothing was found at all does the
    // failure still throw, so the screen can report honestly instead
    // of showing "no transactions" as if it were fact.
    const fetchBatch = async (): Promise<RpcLog[][]> =>
      Promise.all(
        batch.map(async ({ fromBlock, toBlock: tb }) => {
          const range = hexRange(fromBlock, tb);
          // Two topic-filtered queries, no contract-address filter:
          // transfers FROM the wallet, and transfers TO it. A
          // self-transfer (from == to == me) matches both and is
          // deduped below by tx hash + log index.
          const [fromLogs, toLogs] = await Promise.all([
            rpcCall(rpcUrls, 'eth_getLogs', [{ ...range, topics: [TRANSFER_TOPIC, meTopic] }]),
            rpcCall(rpcUrls, 'eth_getLogs', [{ ...range, topics: [TRANSFER_TOPIC, null, meTopic] }]),
          ]);
          return [
            ...(Array.isArray(fromLogs) ? (fromLogs as RpcLog[]) : []),
            ...(Array.isArray(toLogs) ? (toLogs as RpcLog[]) : []),
          ];
        }),
      );
    try {
      batchLogs = await fetchBatch();
    } catch (e) {
      if (isRpcLimitError(e) && pageSize > 100) {
        pageSize = Math.max(100, Math.floor(pageSize / 2));
        continue;
      }
      try {
        batchLogs = await fetchBatch();
      } catch (e2) {
        if (isRpcLimitError(e2) && pageSize > 100) {
          pageSize = Math.max(100, Math.floor(pageSize / 2));
          continue;
        }
        if (out.length > 0) {
          out.sort((a, b) => b.at - a.at);
          return out;
        }
        throw e2;
      }
    }
    pages += batch.length;
    toBlock = batch[batch.length - 1].fromBlock - 1;
    for (const logs of batchLogs) {
      for (const log of logs) {
        if (!log || !Array.isArray(log.topics) || log.topics.length < 3) continue;
        const from = topicAddress(log.topics[1]);
        const to = topicAddress(log.topics[2]);
        if (from !== me && to !== me) continue;
        const dedupeKey = `${log.transactionHash}:${log.logIndex}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        const tokenAddress = (log.address ?? '').toLowerCase();
        let meta = metaCache.get(tokenAddress);
        if (!meta) {
          meta = await fetchTokenMeta(chain, tokenAddress, rpcUrls);
          metaCache.set(tokenAddress, meta);
        }
        let value = 0n;
        try {
          value = BigInt(log.data ?? '0x0');
        } catch {
          value = 0n;
        }
        const amount = Number(value) / 10 ** meta.decimals;
        if (!Number.isFinite(amount)) continue;
        const at = await fetchBlockTimeMs(chain, log.blockNumber, timeCache, rpcUrls);
        const kind: TxKind = from === me ? 'sent' : 'received';
        const rec: TxRecord = {
          id: dedupeKey,
          hash: log.transactionHash,
          kind,
          token: meta.symbol,
          tokenAddress,
          amount,
          amountRaw: value.toString(),
          usd: null,
          counterparty: kind === 'sent' ? to : from,
          at,
          status: 'confirmed',
          isSpam: false,
          chainId: chain.id,
          blockNumber: parseInt(log.blockNumber, 16) || null,
        };
        rec.isSpam = isDustOrSpam(rec);
        out.push(rec);
        if (out.length >= maxTxs) break;
      }
      if (out.length >= maxTxs) break;
    }
  }
  out.sort((a, b) => b.at - a.at);
  return out;
}

/* ------------------------------------------------------------------ */
/* On-device on-chain history cache (admin History control).         */
/*                                                                    */
/* When the admin turns the cache on, fetched on-chain rows are kept */
/* on-device (kv storage, same store as the local ledger) keyed by   */
/* chain + wallet, and reused while fresh instead of calling the     */
/* endpoint on every History open. A stale entry is still kept as a  */
/* fallback when a fresh fetch fails, so the screen shows last-known */
/* rows with a note instead of going blank. The local ledger is      */
/* never cached here — it is already on-device and always read fresh.*/
/* ------------------------------------------------------------------ */

/** Fresh for this long; older entries trigger a fresh fetch. */
export const HISTORY_CACHE_TTL_MS = 5 * 60 * 1000;

/** Blocks re-scanned below the newest cached row on an incremental
 *  fetch (see fetchHistory): a small overlap so a late-arriving or
 *  re-orged row at the boundary is not missed. 100 blocks is ~5 min
 *  on BNB (3s blocks), ~50s on Arc. */
export const HISTORY_INCREMENTAL_OVERLAP_BLOCKS = 100;

/** On-chain rows are cached at most this many per chain + wallet, so
 *  the merged cache (old rows + newly fetched rows) cannot grow
 *  without bound on a wallet with years of activity. */
export const HISTORY_CACHE_MAX_ROWS = 200;

/**
 * The RPC endpoints the history scan tries, in order, for one chain.
 * Admin-managed nodes for the chain come first (the order the admin
 * set them in), then the legacy single History RPC endpoint from the
 * Chain Manager, then the chain's built-in public RPCs. Duplicates
 * are dropped. When every node fails, the scan reports the failure
 * instead of silently showing an empty list.
 */
export function resolveHistoryRpcUrls(
  chain: ChainConfig,
  settings: HistorySettings,
  adminNodes?: { chainId: string; url: string; enabled: boolean }[] | null,
): string[] {
  const out: string[] = [];
  const push = (url: string | null | undefined) => {
    if (typeof url !== 'string') return;
    const trimmed = url.trim();
    if (trimmed !== '' && !out.includes(trimmed)) out.push(trimmed);
  };
  for (const n of adminNodes ?? []) {
    if (n.chainId === chain.id && n.enabled) push(n.url);
  }
  push(settings.rpcEndpoint);
  for (const u of chain.rpcUrls ?? []) push(u);
  push(chain.rpcUrl);
  return out;
}

/** Merge a previously cached on-chain list with newly fetched rows
 *  (incremental fetch): rows are deduped by id (tx hash + log index),
 *  newest first, capped so the on-device cache stays bounded. A fresh
 *  row for a hash already cached wins — it carries the newer data. */
export function mergeOnChainRows(cached: TxRecord[], fresh: TxRecord[]): TxRecord[] {
  const seen = new Set<string>();
  const merged: TxRecord[] = [];
  for (const row of [...fresh, ...cached]) {
    const key = row.id || row.hash;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(row);
  }
  merged.sort((a, b) => b.at - a.at);
  return merged.slice(0, HISTORY_CACHE_MAX_ROWS);
}

const HISTORY_CACHE_KEY_PREFIX = 'stelix_history_cache_v1';

function historyCacheKey(chainId: string, address: string): string {
  return `${HISTORY_CACHE_KEY_PREFIX}:${chainId}:${address.toLowerCase()}`;
}

export interface CachedOnChainHistory {
  txs: TxRecord[];
  savedAt: number;
}

export async function readCachedOnChainHistory(
  chainId: string,
  address: string,
): Promise<CachedOnChainHistory | null> {
  try {
    const raw = await kvGet(historyCacheKey(chainId, address));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const { txs, savedAt } = parsed as { txs?: unknown; savedAt?: unknown };
    if (!Array.isArray(txs) || typeof savedAt !== 'number') return null;
    const rows = txs.filter(
      (t): t is TxRecord =>
        !!t && typeof t === 'object' && typeof (t as TxRecord).hash === 'string',
    );
    return { txs: rows, savedAt };
  } catch {
    return null;
  }
}

export async function saveCachedOnChainHistory(
  chainId: string,
  address: string,
  txs: TxRecord[],
  savedAt: number = Date.now(),
): Promise<void> {
  try {
    await kvSet(historyCacheKey(chainId, address), JSON.stringify({ txs, savedAt }));
  } catch {
    // Cache persistence is best-effort; history still renders.
  }
}

/** Admin History controls, resolved defensively: an unknown mode or a
 *  non-http(s) endpoint falls back to the defaults, never to a crash. */
export function resolveHistorySettings(settings?: HistorySettings | null): HistorySettings {
  if (!settings) return { ...DEFAULT_HISTORY_SETTINGS };
  const mode =
    settings.mode === 'local' || settings.mode === 'onchain' || settings.mode === 'both'
      ? settings.mode
      : 'both';
  const rpcEndpoint =
    typeof settings.rpcEndpoint === 'string' && /^https?:\/\//i.test(settings.rpcEndpoint.trim())
      ? settings.rpcEndpoint.trim()
      : null;
  return {
    rpcEndpoint,
    cacheEnabled: settings.cacheEnabled !== false,
    mode,
  };
}

export async function fetchHistory(
  chainId: string,
  address: string,
  opts?: {
    page?: number;
    offset?: number;
    tokenAddresses?: string[];
    /** Admin History controls from /api/sync; defaults when absent. */
    historySettings?: HistorySettings | null;
    /** Admin-managed RPC nodes from /api/sync (parsed by
     *  parseRpcNodes in adminSync.ts); tried first for the log scan. */
    rpcNodes?: { chainId: string; url: string; enabled: boolean }[] | null;
    /** Explicit refresh (pull-to-refresh): bypass a fresh cache. */
    forceRefresh?: boolean;
    /** Injected clock for tests. */
    now?: number;
  },
): Promise<HistoryResult> {
  const chain = getChain(chainId);
  const startedAt = Date.now();
  const now = opts?.now ?? startedAt;
  const settings = resolveHistorySettings(opts?.historySettings);
  // Plain-language note shown when an on-chain source could not be
  // reached, so the screen never shows a bare empty list with no
  // explanation. The local ledger below still shows the wallet's own
  // recent activity in that case.
  const partialNote = `Some past activity on ${getChainDisplayName(chain)} could not be loaded right now, so only your recent activity in this app is shown. Pull to refresh to try again.`;
  // Local ledger for this chain (Phase B merge): every wallet held in
  // this app, not just the active address — a send from another wallet
  // on this device was recorded under that wallet's address and was
  // invisible until now. A failed read never blocks on-chain history
  // — it just means no local rows. Mode 'onchain' skips the ledger entirely.
  let local: LocalTxRecord[] = [];
  if (settings.mode !== 'onchain') {
    try {
      local = await listLocalTxsForChain(chain.id);
    } catch {
      try {
        local = await listLocalTxs(address, chain.id);
      } catch {
        local = [];
      }
    }
  }
  // Mode 'local': the on-chain sources are never called — the screen
  // shows the ledger only, and no fetch can fail or blank it.
  if (settings.mode === 'local') {
    return {
      chain,
      address,
      txs: mergeHistoryTxs(local, []),
      status: 'ok',
      error: null,
      notice: null,
      updatedAt: startedAt,
    };
  }
  // Cache (admin toggle): a fresh on-device copy answers without a
  // network call; a stale copy is kept as the fallback below when a
  // fresh fetch fails. Pull-to-refresh bypasses a fresh copy.
  // The cache is read even on a forced refresh: the copy is then not
  // USED as fresh, but its newest block tells the incremental scan
  // where to start (see sinceBlock below), so a refresh only fetches
  // transactions the phone does not already hold.
  let cached: CachedOnChainHistory | null = null;
  let cachedFresh = false;
  if (settings.cacheEnabled) {
    cached = await readCachedOnChainHistory(chain.id, address);
    cachedFresh = !opts?.forceRefresh && cached !== null && now - cached.savedAt < HISTORY_CACHE_TTL_MS;
  }
  if (cachedFresh && cached) {
    return {
      chain,
      address,
      txs: mergeHistoryTxs(local, cached.txs),
      status: 'ok',
      error: null,
      notice: null,
      updatedAt: startedAt,
    };
  }
  // Incremental scan start: the newest block already held on-device,
  // minus a small overlap (see HISTORY_INCREMENTAL_OVERLAP_BLOCKS).
  // Undefined when nothing is cached — the scan then walks the full
  // budget as before.
  const cachedNewestBlock = cached
    ? cached.txs.reduce((max, t) => Math.max(max, t.blockNumber ?? 0), 0)
    : 0;
  const sinceBlock = cachedNewestBlock > 0 ? Math.max(0, cachedNewestBlock - HISTORY_INCREMENTAL_OVERLAP_BLOCKS) : undefined;
  const saveCache = async (txs: TxRecord[]): Promise<void> => {
    if (settings.cacheEnabled) await saveCachedOnChainHistory(chain.id, address, txs, now);
  };
  if (chain.kind === 'solana') {
    // Solana history comes from the RPC itself (getSignaturesForAddress +
    // getParsedTransaction) — no explorer API key needed. An EVM address
    // is meaningless here; the caller passes the derived Solana address.
    try {
      const solTxs = await fetchSolanaHistory(address);
      const symbolCache = new Map<string, string>();
      const txs: TxRecord[] = [];
      for (const st of solTxs) {
        if (st.solChange !== 0) {
          const sent = st.solChange < 0;
          txs.push({
            id: st.signature,
            hash: st.signature,
            kind: sent ? 'sent' : 'received',
            token: chain.nativeSymbol,
            tokenAddress: null,
            amount: Math.abs(st.solChange),
            amountRaw: String(Math.round(Math.abs(st.solChange) * 1e9)),
            usd: null,
            at: st.blockTime !== null ? st.blockTime * 1000 : st.slot,
            status: st.failed ? 'failed' : 'confirmed',
            isSpam: false,
            chainId: chain.id,
            blockNumber: st.slot,
          });
        }
        for (const tc of st.tokenChanges) {
          let symbol = symbolCache.get(tc.mint);
          if (!symbol) {
            const ds = await fetchDexScreenerToken(chain.id, tc.mint);
            symbol = ds?.symbol ?? `${tc.mint.slice(0, 4)}…${tc.mint.slice(-4)}`;
            symbolCache.set(tc.mint, symbol);
          }
          txs.push({
            id: `${st.signature}:${tc.mint}`,
            hash: st.signature,
            kind: tc.change < 0 ? 'sent' : 'received',
            token: symbol,
            tokenAddress: tc.mint,
            amount: Math.abs(tc.change),
            amountRaw: String(Math.round(Math.abs(tc.change) * 10 ** tc.decimals)),
            usd: null,
            at: st.blockTime !== null ? st.blockTime * 1000 : st.slot,
            status: st.failed ? 'failed' : 'confirmed',
            isSpam: false,
            chainId: chain.id,
            blockNumber: st.slot,
          });
        }
      }
      txs.sort((a, b) => b.at - a.at);
      await saveCache(txs);
      return { chain, address, txs: mergeHistoryTxs(local, txs), status: 'ok', error: null, notice: null, updatedAt: Date.now() };
    } catch {
      // A stale on-device copy still beats a blank screen.
      if (cached) {
        return {
          chain,
          address,
          txs: mergeHistoryTxs(local, cached.txs),
          status: 'ok',
          error: null,
          notice: partialNote,
          updatedAt: startedAt,
        };
      }
      return {
        chain,
        address,
        txs: mergeHistoryTxs(local, []),
        status: local.length > 0 ? 'ok' : 'error',
        error:
          local.length > 0
            ? null
            : 'Could not load Solana history. Check your connection and try again.',
        notice: local.length > 0 ? partialNote : null,
        updatedAt: startedAt,
      };
    }
  }
  // Keyless first, always: Blockscout v2 where a public instance
  // exists (Arc, Ethereum, Base), then — only if a key is already
  // set — the Etherscan-family APIs, then the keyless public-RPC
  // Transfer-log scan. No step asks the user for anything, and no
  // key is ever required: with no key at all the Blockscout and
  // log-scan paths still return real transactions.
  // NOTE (verified live 2026-11-29): Arc's explorer answers every
  // API call with a Cloudflare challenge page instead of JSON, so
  // Blockscout fails there and the RPC log scan below becomes the
  // only on-chain source. The scan is wallet-centric — every Transfer
  // involving the wallet, for any token, up to 500,000 blocks back —
  // but native-asset moves still leave no log, so an empty scan is
  // NOT proof of no history. That is why a failed Blockscout always
  // carries `notice`, even when the scan itself succeeds.
  const bsBase = blockscoutBaseFor(chain);
  let blockscoutFailed = false;
  if (bsBase) {
    try {
      const { txs, partial } = await fetchBlockscoutHistory(chain, address, bsBase);
      await saveCache(txs);
      return { chain, address, txs: mergeHistoryTxs(local, txs), status: 'ok', error: null, notice: partial ? partialNote : null, updatedAt: Date.now() };
    } catch {
      // Fall through to the next source; the user sees one plain message.
      blockscoutFailed = true;
    }
  }
  const apiKey = await getExplorerApiKeyAsync();
  if (apiKey) {
    const chainIdNum = EXPLORER_CHAIN_IDS[chain.id];
    const page = opts?.page ?? 1;
    const offset = opts?.offset ?? 50;
    // Etherscan API v2 (documented multi-chain endpoint), per-chain base as fallback.
    const urls = chainIdNum
      ? [
          `https://api.etherscan.io/v2/api?chainid=${chainIdNum}&module=account&action=tokentx&address=${address}&page=${page}&offset=${offset}&sort=desc&apikey=${apiKey}`,
          `https://api.etherscan.io/v2/api?chainid=${chainIdNum}&module=account&action=txlist&address=${address}&page=${page}&offset=${offset}&sort=desc&apikey=${apiKey}`,
        ]
      : [];
    if (chain.explorerApiUrl) {
      urls.push(
        `${chain.explorerApiUrl}?module=account&action=tokentx&address=${address}&page=${page}&offset=${offset}&sort=desc&apikey=${apiKey}`,
      );
    }
    for (const url of urls) {
      try {
        const res = await fetchWithTimeout(url);
        if (!res.ok) {
          continue;
        }
        const json = await res.json();
        if (json?.status !== '1' || !Array.isArray(json?.result)) {
          continue;
        }
        const txs = (json.result as ExplorerTx[])
          .map((r) => mapExplorerTx(r, chain, address))
          .sort((a, b) => b.at - a.at);
        await saveCache(txs);
        return { chain, address, txs: mergeHistoryTxs(local, txs), status: 'ok', error: null, notice: null, updatedAt: Date.now() };
      } catch {
        // Fall through to the next source; the user sees one plain message.
      }
    }
  }
  // Keyless fallback: Transfer logs from the public RPC. Token
  // transfers only, for ANY token the wallet sent or received — the
  // scan is wallet-centric (topic-filtered by the wallet address),
  // so a transfer of a burned, sold-out or never-imported token is
  // visible too, never invented, never key-gated. The endpoints are
  // the admin-managed nodes for this chain first, then the legacy
  // History endpoint, then the chain's built-in public RPCs — each
  // call tries them in order until one answers (see
  // resolveHistoryRpcUrls). The scan is INCREMENTAL when the phone
  // already holds history: it only fetches blocks at or above
  // sinceBlock and merges the new rows into the cached list, so the
  // node is not re-asked for transactions already on the phone.
  // When Blockscout already failed, this scan is only a partial view
  // (native-asset moves leave no log), so the note stays.
  try {
    const rpcUrls = resolveHistoryRpcUrls(chain, settings, opts?.rpcNodes);
    const fresh = await fetchRpcLogHistory(chain, address, {
      tokenAddresses: opts?.tokenAddresses,
      rpcUrls,
      sinceBlock,
    });
    // Incremental merge: new rows on top of the cached list (or the
    // fresh list alone when nothing was cached). The merged list is
    // what gets saved, so the next load starts from its newest block.
    const merged = cached ? mergeOnChainRows(cached.txs, fresh) : fresh;
    await saveCache(merged);
    return { chain, address, txs: mergeHistoryTxs(local, merged), status: 'ok', error: null, notice: blockscoutFailed ? partialNote : null, updatedAt: Date.now() };
  } catch {
    // Every source failed; the plain error below is what the user sees.
  }
  // Every on-chain source failed: a stale on-device copy still beats
  // a blank screen, and the local ledger still shows the wallet's own
  // transactions (including pendings) instead of an empty list. With
  // no local rows and no cached copy either, report the error.
  if (cached) {
    return {
      chain,
      address,
      txs: mergeHistoryTxs(local, cached.txs),
      status: 'ok',
      error: null,
      notice: partialNote,
      updatedAt: startedAt,
    };
  }
  if (local.length > 0) {
    return {
      chain,
      address,
      txs: mergeHistoryTxs(local, []),
      status: 'ok',
      error: null,
      notice: partialNote,
      updatedAt: startedAt,
    };
  }
  return {
    chain,
    address,
    txs: [],
    status: 'error',
    error: `Could not load transaction history on ${getChainDisplayName(chain)} right now. Pull to refresh to try again.`,
    notice: null,
    updatedAt: startedAt,
  };
}
