/**
 * Arc Mainnet default tokens — the pinned list the custodial Arc
 * assets view shows (fetchBalances in lib/balances.ts). EURC and
 * cirBTC appear BY DEFAULT with verified badges — no import needed.
 * USDC is the Arc native gas asset, so it already appears as the
 * native row (address '') and is NOT re-added here as an ERC-20 row;
 * the two ERC-20 rows this module adds are EURC and cirBTC.
 *
 * Addresses verified live on Arc Mainnet (chain 5042) via eth_call /
 * eth_getCode on https://rpc.mainnet.arc.io, 2026-11-29 (name / symbol /
 * decimals / totalSupply read on-chain):
 *   USDC   0x3600000000000000000000000000000000000000, 6 dec
 *          (the Arc native gas asset)
 *   EURC   0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1, 6 dec,
 *          totalSupply ~12,498,164. Sources: docs.arc.io contract
 *          addresses + Circle docs. 0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a
 *          is the Arc TESTNET EURC — never use it on mainnet.
 *   cirBTC 0x171A4217b86A807A64eB94757Db6849fb4bDbAA0,
 *          "Circle Wrapped Bitcoin", 8 dec, totalSupply ~5,224.32.
 *
 * Logos go through the existing TokenLogo resolver (lib/tokenLogos):
 * EURC resolves via Trust Wallet (arc folder, 200) and GeckoTerminal
 * (euro-coin); cirBTC resolves via GeckoTerminal (circle-wrapped-btc).
 * No logo URL is invented here.
 *
 * Zero-balance handling: these are pinned default verified tokens, so
 * they show at $0.00 like the pinned stables — the resolver marks them
 * as ordinary (non-discovered) rows, so the zero-balance discovered-row
 * pruning in balances.ts (dropZeroBalanceDiscoveredRows) never hides
 * them.
 *
 * ARC — ADMIN-GATED, DEFAULT OFF (2026-11-29 correction): ARC has NOT
 * launched. Circle minted 10B ARC at genesis but has not launched it
 * publicly; NO contract address is published anywhere authoritative,
 * and ARC is not gas (fees stay in USDC). ARC is therefore NOT in the
 * default list. It appears only when the admin switches it on AND
 * pastes the official contract address (from Circle/Arc docs at
 * launch) — see ArcGate, served to the app via /api/sync. The gate
 * carries BOTH the toggle and the address; the app lists ARC only
 * when the flag is on AND the address is a valid checksummed address.
 * While off, ARC does not appear at all. ARC metadata (symbol / name /
 * decimals) is read on-chain when the gate is on — never guessed — and
 * a failed read means ARC is not listed.
 *
 * NOTE on the sync field names: the server still serves this gate as
 * circleArcEnabled / circleArcAddress (nested `circleArc` record in a
 * persisted last-good payload). Those are the server's field names —
 * the server side is out of scope here — so this parser reads them
 * as-is; only the app-side type and function names are renamed.
 */
import { ethers } from 'ethers';
import type { ChainConfig } from './chains';
import type { ImportedToken, RegistryTokenInput } from './balances';

/** ARC Mainnet chain id in the wallet registry. */
export const ARC_DEFAULT_TOKENS_CHAIN_ID = 'arc-mainnet';

/** USDC on Arc Mainnet — the native gas asset (already the native row). */
export const ARC_USDC_ADDRESS = '0x3600000000000000000000000000000000000000';

/** One default Arc token: verified address + on-chain metadata. */
export interface ArcDefaultTokenDef {
  symbol: string;
  name: string;
  address: string;
  decimals: number;
  /** CoinGecko id for the price fallback (verified via GeckoTerminal). */
  coingeckoId?: string;
}

/** EURC on Arc Mainnet — verified on-chain 2026-11-29. */
export const ARC_EURC_DEF: ArcDefaultTokenDef = {
  symbol: 'EURC',
  name: 'EURC',
  address: '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1',
  decimals: 6,
  coingeckoId: 'euro-coin',
};

/** cirBTC on Arc Mainnet — verified on-chain 2026-11-29. */
export const ARC_CIRBTC_DEF: ArcDefaultTokenDef = {
  symbol: 'cirBTC',
  name: 'Circle Wrapped Bitcoin',
  address: '0x171A4217b86A807A64eB94757Db6849fb4bDbAA0',
  decimals: 8,
  coingeckoId: 'circle-wrapped-btc',
};

/** The ERC-20 rows this module adds to a balance list (USDC excluded:
 *  it is already the native row on Arc). */
export const ARC_DEFAULT_ERC20_DEFS: ArcDefaultTokenDef[] = [
  ARC_EURC_DEF,
  ARC_CIRBTC_DEF,
];

// ---------------------------------------------------------------------------
// ARC gate — admin-controlled, default OFF, served via /api/sync
// ---------------------------------------------------------------------------

/** The ARC gate as served by /api/sync: the toggle AND the contract
 *  address together. Default (nothing saved yet): off, no address. */
export interface ArcGate {
  enabled: boolean;
  address: string | null;
}

export const ARC_GATE_OFF: ArcGate = { enabled: false, address: null };

/** True when the address is a well-formed 0x EVM address. ethers
 *  isAddress also enforces the EIP-55 checksum on mixed-case input
 *  (all-lower / all-upper pass as unchecksummed but valid) — a
 *  malformed or empty address never passes. */
export function isValidArcAddress(address: string | null | undefined): address is string {
  if (typeof address !== 'string') return false;
  const trimmed = address.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(trimmed)) return false;
  try {
    return ethers.isAddress(trimmed);
  } catch {
    return false;
  }
}

/** True only when ARC may be listed: the admin switched it on AND a
 *  valid contract address is configured. Anything else — off, empty,
 *  malformed — means ARC does not appear at all. Pure, unit-tested. */
export function isArcListed(gate: ArcGate | null | undefined): gate is ArcGate & { address: string } {
  if (!gate || gate.enabled !== true) return false;
  return isValidArcAddress(gate.address);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function asBool(v: unknown): boolean {
  return v === true || v === 1;
}

/**
 * Parse the ARC gate from a GET /api/sync body. Reads the flat
 * top-level fields (circleArcEnabled / circleArcAddress — the shape
 * the Worker serves); a nested `circleArc` record is accepted as a
 * fallback (the parsed shape a persisted last-good payload carries,
 * with the short names enabled / address). Every field is optional and
 * validated — a missing, mistyped or malformed value falls back to OFF
 * / null, never to a crash or a listed ARC. A malformed stored address
 * is dropped (null), so ARC stays unlisted even when the flag is on.
 */
export function parseArcGate(body: unknown): ArcGate {
  if (!isRecord(body)) return { ...ARC_GATE_OFF };
  const nested = isRecord(body.circleArc) ? body.circleArc : {};
  // Flat top-level fields (the shape the Worker serves) win; the nested
  // `circleArc` record is the parsed shape a persisted last-good
  // payload carries, and it uses the short names (enabled / address).
  const enabledRaw = body.circleArcEnabled !== undefined ? body.circleArcEnabled : nested.enabled;
  const addressRaw = body.circleArcAddress !== undefined ? body.circleArcAddress : nested.address;
  const enabled = asBool(enabledRaw);
  const address =
    typeof addressRaw === 'string' && isValidArcAddress(addressRaw.trim())
      ? addressRaw.trim()
      : null;
  return { enabled, address };
}

// ---------------------------------------------------------------------------
// Shared default list
// ---------------------------------------------------------------------------

/** The admin registry's verified value for one address, or undefined
 *  when the registry has no row for it. A registry row with verified =
 *  false overrides the verified-by-default badge — the same rule as
 *  verifiedByDefault in lib/balances.ts, repeated here so this module
 *  does not import balances.ts (which imports this module). */
function registryVerified(
  registry: RegistryTokenInput[],
  chainId: string,
  address: string,
): boolean | undefined {
  const row = registry.find(
    (r) => r.chainId === chainId && r.address.toLowerCase() === address.toLowerCase(),
  );
  return row?.verified;
}

function isRegistryHidden(registry: RegistryTokenInput[], chainId: string, address: string): boolean {
  return registry.some(
    (r) => r.chainId === chainId && r.address.toLowerCase() === address.toLowerCase() && r.hidden === true,
  );
}

/** Minimal ERC-20 metadata ABI for the ARC on-chain read. */
const ERC20_META_ABI = [
  'function symbol() view returns (string)',
  'function name() view returns (string)',
  'function decimals() view returns (uint8)',
] as const;

/** Read an ERC-20's symbol / name / decimals from the chain. Used ONLY
 *  for ARC (whose metadata is not known until launch) — the two
 *  verified tokens carry hardcoded on-chain-verified metadata above.
 *  Throws when the contract cannot be read: the caller skips ARC
 *  instead of listing it with guessed metadata. */
export async function readArcTokenMetadata(
  chain: ChainConfig,
  address: string,
): Promise<{ symbol: string; name: string; decimals: number }> {
  const provider = new ethers.JsonRpcProvider(chain.rpcUrl);
  const contract = new ethers.Contract(address, ERC20_META_ABI, provider);
  const [symbol, name, decimals] = await Promise.all([
    contract.symbol() as Promise<string>,
    contract.name() as Promise<string>,
    contract.decimals() as Promise<number>,
  ]);
  return { symbol, name, decimals: Number(decimals) };
}

export interface ArcDefaultTokensDeps {
  /** Injectable ARC metadata read (tests stub it; production reads on-chain). */
  resolveArcMetadata?: (
    chain: ChainConfig,
    address: string,
  ) => Promise<{ symbol: string; name: string; decimals: number }>;
}

/**
 * The pinned Arc ERC-20 rows for one chain's balance list: EURC
 * and cirBTC on Arc Mainnet, plus ARC when the gate allows it.
 * Every other chain returns [] — these tokens exist only on Arc.
 *
 * Rows are verified BY DEFAULT (unless the admin registry explicitly
 * unverified that address) and are ordinary (non-discovered) rows, so
 * they show at $0.00 and are never pruned by the zero-balance
 * discovered-row rule. A token already listed (registry row or user
 * import) is skipped, never duplicated; a registry-hidden token is
 * skipped too. USDC is never added here — it is already the native row.
 * ARC metadata is read on-chain; an unreadable ARC contract means ARC
 * is not listed at all. Never throws: any failure yields the rows that
 * could be built (or []).
 */
export async function resolveArcDefaultTokens(
  chain: ChainConfig,
  already: ImportedToken[],
  registry: RegistryTokenInput[] = [],
  gate: ArcGate | null | undefined = ARC_GATE_OFF,
  deps: ArcDefaultTokensDeps = {},
): Promise<ImportedToken[]> {
  if (chain.id !== ARC_DEFAULT_TOKENS_CHAIN_ID) return [];
  const out: ImportedToken[] = [];
  const listed = new Set(already.map((t) => t.address.toLowerCase()));
  for (const def of ARC_DEFAULT_ERC20_DEFS) {
    const key = def.address.toLowerCase();
    if (listed.has(key)) continue;
    if (isRegistryHidden(registry, chain.id, def.address)) continue;
    listed.add(key);
    out.push({
      chainId: chain.id,
      address: def.address,
      symbol: def.symbol,
      name: def.name,
      decimals: def.decimals,
      coingeckoId: def.coingeckoId,
      verified: registryVerified(registry, chain.id, def.address) !== false,
    });
  }
  if (isArcListed(gate)) {
    const arcAddress = gate.address;
    const key = arcAddress.toLowerCase();
    if (!listed.has(key) && !isRegistryHidden(registry, chain.id, arcAddress)) {
      try {
        const resolve = deps.resolveArcMetadata ?? readArcTokenMetadata;
        const meta = await resolve(chain, arcAddress);
        if (meta.symbol && meta.name && Number.isFinite(meta.decimals)) {
          out.push({
            chainId: chain.id,
            address: arcAddress,
            symbol: meta.symbol,
            name: meta.name,
            decimals: meta.decimals,
            verified: registryVerified(registry, chain.id, arcAddress) !== false,
          });
        }
        // An empty / malformed metadata read lists nothing — ARC stays
        // hidden rather than appearing with guessed metadata.
      } catch {
        // Unreadable ARC contract: not listed, never zero-filled.
      }
    }
  }
  return out;
}
