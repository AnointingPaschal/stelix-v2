/**
 * Circle wallet default tokens on Arc Mainnet — the SHARED list used by
 * BOTH the Circle wallet screen (src/app/circle.tsx) and the custodial
 * Arc assets view (fetchBalances in lib/balances.ts). One list, one
 * place: never hand-add registry rows for these tokens and never
 * duplicate the list in a second file.
 *
 * The list (2026-11-29, Item 2, USYC removed 2026-11-29 at the user's
 * instruction): USDC, EURC and cirBTC appear BY DEFAULT with verified
 * badges — no import needed. USDC is the Arc native gas asset, so it
 * already appears as the native row (address '') and is NOT re-added
 * here as an ERC-20 row; the two ERC-20 rows this module adds are
 * EURC and cirBTC.
 *
 * Addresses verified live on Arc Mainnet (chain 5042) via eth_call /
 * eth_getCode on https://rpc.mainnet.arc.io, 2026-11-29 (name / symbol /
 * decimals / totalSupply read on-chain):
 *   USDC   0x3600000000000000000000000000000000000000, 6 dec
 *          (already in the app — circle.ts CIRCLE_USDC_ARC_MAINNET)
 *   EURC   0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1, 6 dec,
 *          totalSupply ~12,498,164. Sources: docs.arc.io contract
 *          addresses + Circle docs. 0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a
 *          is the Arc TESTNET EURC — never use it on mainnet.
 *   USYC   0x8a5D989Bbb96929F689B0200f435f53dA42bF490, "US Yield Coin",
 *          6 dec, totalSupply 0 on Arc (minimal proxy, 183 bytes).
 *          VERIFIED but NOT LISTED: removed from the default list
 *          2026-11-29 at the user's instruction ("Remove usyc") — it
 *          showed at $0.00 with no price and no logo. The address is
 *          kept here (and pinned in tests) so a held USYC balance
 *          still resolves, and the admin-gated yield feature below
 *          still has its contracts. No buy / redeem / yield flow is
 *          built here — that is a later, eligibility-gated item.
 *   cirBTC 0x171A4217b86A807A64eB94757Db6849fb4bDbAA0,
 *          "Circle Wrapped Bitcoin", 8 dec, totalSupply ~5,224.32.
 *
 * Logos go through the existing TokenLogo resolver (lib/tokenLogos):
 * EURC resolves via Trust Wallet (arc folder, 200) and GeckoTerminal
 * (euro-coin); cirBTC resolves via GeckoTerminal (circle-wrapped-btc).
 * USYC resolves NOWHERE (no Trust Wallet logo, no DexScreener pair,
 * no GeckoTerminal entry — totalSupply is 0, so no pool exists); it is
 * no longer listed, so the letter fallback never shows for it. No logo
 * URL is invented here.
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
 * launch) — see CircleArcGate, served to the app via /api/sync as
 * circleArcEnabled / circleArcAddress. The gate carries BOTH the toggle
 * and the address; the app lists ARC only when the flag is on AND the
 * address is a valid checksummed address. While off, ARC does not
 * appear at all. ARC metadata (symbol / name / decimals) is read
 * on-chain when the gate is on — never guessed — and a failed read
 * means ARC is not listed.
 */
import { ethers } from 'ethers';
import { CIRCLE_USDC_ARC_MAINNET } from './circle';
import type { ChainConfig } from './chains';
import type { ImportedToken, RegistryTokenInput } from './balances';
import type { CircleProducts } from './circleProducts';

/** ARC Mainnet chain id in the wallet registry. */
export const CIRCLE_TOKENS_CHAIN_ID = 'arc-mainnet';

/** One default Circle token: verified address + on-chain metadata. */
export interface CircleDefaultTokenDef {
  symbol: string;
  name: string;
  address: string;
  decimals: number;
  /** CoinGecko id for the price fallback (verified via GeckoTerminal). */
  coingeckoId?: string;
}

/** USDC on Arc Mainnet — the native gas asset (already the native row). */
export const CIRCLE_USDC_DEF: CircleDefaultTokenDef = {
  symbol: 'USDC',
  name: 'USD Coin',
  address: CIRCLE_USDC_ARC_MAINNET,
  decimals: 6,
  coingeckoId: 'usd-coin',
};

/** EURC on Arc Mainnet — verified on-chain 2026-11-29. */
export const CIRCLE_EURC_DEF: CircleDefaultTokenDef = {
  symbol: 'EURC',
  name: 'EURC',
  address: '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1',
  decimals: 6,
  coingeckoId: 'euro-coin',
};

/** USYC on Arc Mainnet — verified on-chain 2026-11-29 (supply 0). */
export const CIRCLE_USYC_DEF: CircleDefaultTokenDef = {
  symbol: 'USYC',
  name: 'US Yield Coin',
  address: '0x8a5D989Bbb96929F689B0200f435f53dA42bF490',
  decimals: 6,
};

/** cirBTC on Arc Mainnet — verified on-chain 2026-11-29. */
export const CIRCLE_CIRBTC_DEF: CircleDefaultTokenDef = {
  symbol: 'cirBTC',
  name: 'Circle Wrapped Bitcoin',
  address: '0x171A4217b86A807A64eB94757Db6849fb4bDbAA0',
  decimals: 8,
  coingeckoId: 'circle-wrapped-btc',
};

/** The three default Circle tokens, in display order. USDC first: it is
 *  the native row on Arc, and the Circle screen lists it first. */
export const CIRCLE_DEFAULT_TOKEN_DEFS: CircleDefaultTokenDef[] = [
  CIRCLE_USDC_DEF,
  CIRCLE_EURC_DEF,
  CIRCLE_CIRBTC_DEF,
];

/** The ERC-20 rows this module adds to a balance list (USDC excluded:
 *  it is already the native row on Arc). */
export const CIRCLE_DEFAULT_ERC20_DEFS: CircleDefaultTokenDef[] = [
  CIRCLE_EURC_DEF,
  CIRCLE_CIRBTC_DEF,
];

// ---------------------------------------------------------------------------
// ARC gate — admin-controlled, default OFF, served via /api/sync
// ---------------------------------------------------------------------------

/** The ARC gate as served by /api/sync: the toggle AND the contract
 *  address together. Default (nothing saved yet): off, no address. */
export interface CircleArcGate {
  enabled: boolean;
  address: string | null;
}

export const CIRCLE_ARC_GATE_OFF: CircleArcGate = { enabled: false, address: null };

/** True when the address is a well-formed 0x EVM address. ethers
 *  isAddress also enforces the EIP-55 checksum on mixed-case input
 *  (all-lower / all-upper pass as unchecksummed but valid) — a
 *  malformed or empty address never passes. */
export function isValidCircleArcAddress(address: string | null | undefined): address is string {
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
export function isCircleArcListed(gate: CircleArcGate | null | undefined): gate is CircleArcGate & { address: string } {
  if (!gate || gate.enabled !== true) return false;
  return isValidCircleArcAddress(gate.address);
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
export function parseCircleArcGate(body: unknown): CircleArcGate {
  if (!isRecord(body)) return { ...CIRCLE_ARC_GATE_OFF };
  const nested = isRecord(body.circleArc) ? body.circleArc : {};
  // Flat top-level fields (the shape the Worker serves) win; the nested
  // `circleArc` record is the parsed shape a persisted last-good
  // payload carries, and it uses the short names (enabled / address).
  const enabledRaw = body.circleArcEnabled !== undefined ? body.circleArcEnabled : nested.enabled;
  const addressRaw = body.circleArcAddress !== undefined ? body.circleArcAddress : nested.address;
  const enabled = asBool(enabledRaw);
  const address =
    typeof addressRaw === 'string' && isValidCircleArcAddress(addressRaw.trim())
      ? addressRaw.trim()
      : null;
  return { enabled, address };
}

// ---------------------------------------------------------------------------
// Shared default list
// ---------------------------------------------------------------------------

/** The default Circle token defs, with ARC appended only when the gate
 *  allows it (on + valid address). ARC metadata comes from the chain
 *  at list time (see resolveCircleDefaultTokens) — this only carries
 *  the address, never guessed symbol / decimals. Pure, unit-tested. */
export function getCircleDefaultTokens(
  gate: CircleArcGate | null | undefined,
): (CircleDefaultTokenDef | { symbol: 'ARC'; name: 'Arc'; address: string; decimals: null })[] {
  const defs: (CircleDefaultTokenDef | { symbol: 'ARC'; name: 'Arc'; address: string; decimals: null })[] = [
    ...CIRCLE_DEFAULT_TOKEN_DEFS,
  ];
  if (isCircleArcListed(gate)) {
    defs.push({ symbol: 'ARC', name: 'Arc', address: gate.address, decimals: null });
  }
  return defs;
}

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
 *  for ARC (whose metadata is not known until launch) — the three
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

export interface CircleDefaultTokensDeps {
  /** Injectable ARC metadata read (tests stub it; production reads on-chain). */
  resolveArcMetadata?: (
    chain: ChainConfig,
    address: string,
  ) => Promise<{ symbol: string; name: string; decimals: number }>;
}

/**
 * The pinned Circle ERC-20 rows for one chain's balance list: EURC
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
 *
 * Circle Products switches (lib/circleProducts.ts): EURC is skipped
 * when products.eurc is false and cirBTC when products.cirbtc is
 * false — the admin switching a product off removes it from the list
 * within one sync. A null / omitted products object lists both (the
 * pre-products behaviour), so older callers keep working.
 */
export async function resolveCircleDefaultTokens(
  chain: ChainConfig,
  already: ImportedToken[],
  registry: RegistryTokenInput[] = [],
  gate: CircleArcGate | null | undefined = CIRCLE_ARC_GATE_OFF,
  deps: CircleDefaultTokensDeps = {},
  products?: CircleProducts | null,
): Promise<ImportedToken[]> {
  if (chain.id !== CIRCLE_TOKENS_CHAIN_ID) return [];
  const out: ImportedToken[] = [];
  const listed = new Set(already.map((t) => t.address.toLowerCase()));
  for (const def of CIRCLE_DEFAULT_ERC20_DEFS) {
    if (def.symbol === 'EURC' && products && products.eurc === false) continue;
    if (def.symbol === 'cirBTC' && products && products.cirbtc === false) continue;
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
  if (isCircleArcListed(gate)) {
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

// ---------------------------------------------------------------------------
// USYC yield — admin-gated, DEFAULT OFF, admin-flag-only gate (Item 5,
// 2026-11-29). Gated feature, honest by design: the yield section is
// visible ONLY when the admin switches it on (served via /api/sync as
// circleUsycYieldEnabled). There is NO on-chain eligibility check and
// NO subscribe / redeem flow, deliberately — see below.
// ---------------------------------------------------------------------------

/** USYC system contracts on Arc Mainnet (chain 5042). Addresses from
 *  the Arc docs contract-addresses page + Hashnote's USYC smart
 *  contract docs (both read 2026-11-29); they match the addresses
 *  the task verified live via eth_call / eth_getCode. */
export const CIRCLE_USYC_TELLER_ARC_MAINNET =
  '0x51A8CE47dC08ba5CD19c7aa84EA6fD6664f60f9b';
export const CIRCLE_USYC_ORACLE_ARC_MAINNET =
  '0x4BC8d5aCD3d040d2903dD9C5B7048520c6ff537A';
export const CIRCLE_USYC_ENTITLEMENTS_ARC_MAINNET =
  '0xb69ecb156Dc0028198028c501340d5367845ca72';

/** Documented minimum investment for USYC (Circle / Hashnote docs):
 *  US$100,000, institutional entities only. A fact about eligibility,
 *  not a rate — it appears in the unavailable copy below, never as a
 *  balance, price or yield. */
export const USYC_MIN_SUBSCRIPTION_USDC = 100_000;

/**
 * WHY THE GATE IS ADMIN-FLAG-ONLY (verified 2026-11-29, do not
 * "fix" by guessing a read method):
 *
 * - Entitlements: the Arc docs, Circle's USYC docs and Hashnote's
 *   USYC docs all list the Entitlements contract ADDRESS only. None
 *   of them publishes its ABI or a view function (no isAllowlisted /
 *   isEntitled / hasRole), and the Arc explorer's contract-ABI API
 *   returned HTTP 403 when queried the same day. Circle's Help
 *   Center confirms the contract checks permissions internally on
 *   every transfer / mint / redeem (plus an OFAC sanctions screen),
 *   but no public read method is documented anywhere authoritative.
 *   Calling an unverified selector would be guessing at a
 *   permissioned contract — a wrong guess returns garbage that
 *   could wrongly show (or hide) the yield section.
 * - Oracle: likewise address-only in every authoritative doc. The
 *   price/yield feed is described as Chainlink-compatible by a
 *   third-party adapter (eth_defi), which is not an authoritative
 *   source for this contract, and its decimals were never verified
 *   for the Arc Oracle. No yield figure is shown from it.
 * - Teller (subscribe / redeem): the write path IS verified —
 *   Circle's own quickstart publishes the interface
 *   `deposit(uint256 _assets, address _receiver)` and
 *   `redeem(uint256 _shares, address _receiver, address _account)`
 *   (ERC-4626-style, USDC in / USYC out and back). But no flow is
 *   built on it: USYC is institutional-only (non-U.S. persons under
 *   Regulation S, qualified-purchaser certification, Circle Mint or
 *   Hashnote onboarding, $100,000 minimum, wallet allowlisting via
 *   Entitlements) and a non-allowlisted wallet's deposit / redeem
 *   reverts on-chain. The app owner is an individual with none of
 *   that in place, so any subscribe button built here could never
 *   succeed — a dead button, not a feature. When (and only when) an
 *   eligible institution's allowlisted wallet is in use, the flow to
 *   build is approve(USDC → Teller) + deposit / approve(USYC →
 *   Teller) + redeem as Circle executeContract challenges, with the
 *   Worker's executeContract allowlist extended to the Teller.
 *
 * So: flag ON shows the yield section, and the section's content is
 * the honest unavailable state (below) — no APY, no rate, no price,
 * no balance beyond the live USYC row the item-2 listing already
 * shows, and no subscribe / redeem buttons. Flag OFF (the default)
 * shows nothing new at all: the USYC row keeps its item-2
 * "not available yet" note.
 */

/** The USYC yield gate as served by /api/sync: one toggle.
 *  Default (nothing saved yet): off. */
export interface CircleUsycYieldGate {
  enabled: boolean;
}

export const CIRCLE_USYC_YIELD_GATE_OFF: CircleUsycYieldGate = { enabled: false };

/**
 * Parse the USYC yield gate from a GET /api/sync body. Reads the flat
 * top-level field (circleUsycYieldEnabled — the shape the Worker
 * serves); a nested `circleUsycYield` record is accepted as a
 * fallback (the parsed shape a persisted last-good payload carries,
 * with the short name enabled). Every field is optional — a missing,
 * mistyped or absent value falls back to OFF, never to a shown
 * section.
 */
export function parseCircleUsycYieldGate(body: unknown): CircleUsycYieldGate {
  if (!isRecord(body)) return { ...CIRCLE_USYC_YIELD_GATE_OFF };
  const nested = isRecord(body.circleUsycYield) ? body.circleUsycYield : {};
  const raw =
    body.circleUsycYieldEnabled !== undefined ? body.circleUsycYieldEnabled : nested.enabled;
  return { enabled: asBool(raw) };
}

/** True only when the admin switched the USYC yield section on.
 *  There is no on-chain eligibility input to this decision (see the
 *  note above): the section is admin-flag-only, and its content is
 *  the honest unavailable state. Pure, unit-tested. */
export function isCircleUsycYieldVisible(
  gate: CircleUsycYieldGate | null | undefined,
): boolean {
  return gate?.enabled === true;
}

/** User-facing copy for the yield section's unavailable state. Plain
 *  language, no admin / backend / infrastructure words (silent
 *  rule), and NO rates: no APY, no percentage, no price — the
 *  $100,000 is the documented minimum investment, not a return.
 *  The no-fake-data test pins that no rate ever appears here. */
export const USYC_YIELD_UNAVAILABLE_TITLE = 'USYC yield is not available';
export const USYC_YIELD_UNAVAILABLE_BODY =
  'USYC is shares in a tokenised money market fund, for eligible institutions only — ' +
  'non-US institutions with a $100,000 minimum investment — and only wallets approved ' +
  'for it can hold, buy or redeem it. This wallet has not been confirmed approved, and ' +
  'buying or redeeming USYC is not available in this app, so no yield is shown here.';
