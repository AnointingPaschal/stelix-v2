/**
 * Circle default tokens (Item 2) — the shared list used by BOTH the
 * Circle wallet screen and the custodial Arc assets view, plus the
 * admin-gated ARC switch (default OFF).
 *
 * Addresses / decimals are the values verified live on Arc Mainnet
 * (chain 5042) via eth_call on 2026-11-29 — these tests pin them so a
 * typo or a wrong-network address (e.g. the Arc TESTNET EURC) fails
 * loudly instead of shipping.
 */
import { getChain } from '../chains';
import type { ImportedToken, RegistryTokenInput } from '../balances';
import {
  CIRCLE_ARC_GATE_OFF,
  CIRCLE_CIRBTC_DEF,
  CIRCLE_DEFAULT_ERC20_DEFS,
  CIRCLE_DEFAULT_TOKEN_DEFS,
  CIRCLE_EURC_DEF,
  CIRCLE_USDC_DEF,
  CIRCLE_USYC_DEF,
  CIRCLE_USYC_ENTITLEMENTS_ARC_MAINNET,
  CIRCLE_USYC_ORACLE_ARC_MAINNET,
  CIRCLE_USYC_TELLER_ARC_MAINNET,
  CIRCLE_USYC_YIELD_GATE_OFF,
  getCircleDefaultTokens,
  isCircleArcListed,
  isCircleUsycYieldVisible,
  isValidCircleArcAddress,
  parseCircleArcGate,
  parseCircleUsycYieldGate,
  resolveCircleDefaultTokens,
  USYC_MIN_SUBSCRIPTION_USDC,
  USYC_YIELD_UNAVAILABLE_BODY,
  USYC_YIELD_UNAVAILABLE_TITLE,
  type CircleArcGate,
  type CircleUsycYieldGate,
} from '../circleTokens';
import { CIRCLE_PRODUCTS_ALL_ON } from '../circleProducts';

const ARC = getChain('arc-mainnet');
const BNB = getChain('bnb');

const VALID_ARC_ADDRESS = '0x1111111111111111111111111111111111111111';

function gate(over: Partial<CircleArcGate> = {}): CircleArcGate {
  return { ...CIRCLE_ARC_GATE_OFF, ...over };
}

describe('Circle default token defs (verified Arc Mainnet addresses)', () => {
  it('pins USDC / EURC / USYC / cirBTC addresses, symbols, names and decimals', () => {
    expect(CIRCLE_USDC_DEF).toEqual({
      symbol: 'USDC',
      name: 'USD Coin',
      address: '0x3600000000000000000000000000000000000000',
      decimals: 6,
      coingeckoId: 'usd-coin',
    });
    expect(CIRCLE_EURC_DEF).toEqual({
      symbol: 'EURC',
      name: 'EURC',
      // NOT the Arc testnet EURC 0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a.
      address: '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1',
      decimals: 6,
      coingeckoId: 'euro-coin',
    });
    expect(CIRCLE_USYC_DEF).toEqual({
      symbol: 'USYC',
      name: 'US Yield Coin',
      address: '0x8a5D989Bbb96929F689B0200f435f53dA42bF490',
      decimals: 6,
    });
    expect(CIRCLE_CIRBTC_DEF).toEqual({
      symbol: 'cirBTC',
      name: 'Circle Wrapped Bitcoin',
      address: '0x171A4217b86A807A64eB94757Db6849fb4bDbAA0',
      decimals: 8,
      coingeckoId: 'circle-wrapped-btc',
    });
  });

  it('lists the three defaults in order, USDC first', () => {
    expect(CIRCLE_DEFAULT_TOKEN_DEFS.map((d) => d.symbol)).toEqual(['USDC', 'EURC', 'cirBTC']);
    // The balance-list rows exclude USDC: it is already the native row.
    expect(CIRCLE_DEFAULT_ERC20_DEFS.map((d) => d.symbol)).toEqual(['EURC', 'cirBTC']);
  });
});

describe('ARC gate', () => {
  it('is OFF by default', () => {
    expect(CIRCLE_ARC_GATE_OFF).toEqual({ enabled: false, address: null });
    expect(isCircleArcListed(CIRCLE_ARC_GATE_OFF)).toBe(false);
    expect(isCircleArcListed(null)).toBe(false);
    expect(isCircleArcListed(undefined)).toBe(false);
  });

  it('lists ARC only when ON with a valid address', () => {
    expect(isCircleArcListed(gate({ enabled: true, address: VALID_ARC_ADDRESS }))).toBe(true);
    expect(isCircleArcListed(gate({ enabled: true, address: null }))).toBe(false);
    expect(isCircleArcListed(gate({ enabled: true, address: '' }))).toBe(false);
    expect(isCircleArcListed(gate({ enabled: true, address: 'not-an-address' }))).toBe(false);
    expect(isCircleArcListed(gate({ enabled: true, address: '0x1234' }))).toBe(false);
    expect(isCircleArcListed(gate({ enabled: false, address: VALID_ARC_ADDRESS }))).toBe(false);
  });

  it('validates ARC addresses', () => {
    expect(isValidCircleArcAddress(VALID_ARC_ADDRESS)).toBe(true);
    expect(isValidCircleArcAddress('0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1')).toBe(true);
    expect(isValidCircleArcAddress(null)).toBe(false);
    expect(isValidCircleArcAddress(undefined)).toBe(false);
    expect(isValidCircleArcAddress('')).toBe(false);
    expect(isValidCircleArcAddress('0xZZZZ111111111111111111111111111111111111')).toBe(false);
    expect(isValidCircleArcAddress('1111111111111111111111111111111111111111')).toBe(false);
  });

  it('getCircleDefaultTokens appends ARC only when the gate allows it', () => {
    expect(getCircleDefaultTokens(CIRCLE_ARC_GATE_OFF).map((d) => d.symbol)).toEqual([
      'USDC', 'EURC', 'cirBTC',
    ]);
    const on = getCircleDefaultTokens(gate({ enabled: true, address: VALID_ARC_ADDRESS }));
    expect(on.map((d) => d.symbol)).toEqual(['USDC', 'EURC', 'cirBTC', 'ARC']);
    expect(on[3]).toEqual({ symbol: 'ARC', name: 'Arc', address: VALID_ARC_ADDRESS, decimals: null });
    expect(getCircleDefaultTokens(gate({ enabled: true, address: 'bogus' })).map((d) => d.symbol)).toEqual([
      'USDC', 'EURC', 'cirBTC',
    ]);
  });
});

describe('parseCircleArcGate', () => {
  it('defaults to OFF with no address', () => {
    expect(parseCircleArcGate({})).toEqual(CIRCLE_ARC_GATE_OFF);
    expect(parseCircleArcGate(null)).toEqual(CIRCLE_ARC_GATE_OFF);
    expect(parseCircleArcGate(undefined)).toEqual(CIRCLE_ARC_GATE_OFF);
  });

  it('parses the flat /api/sync fields', () => {
    expect(parseCircleArcGate({ circleArcEnabled: true, circleArcAddress: VALID_ARC_ADDRESS })).toEqual({
      enabled: true,
      address: VALID_ARC_ADDRESS,
    });
    expect(parseCircleArcGate({ circleArcEnabled: 1, circleArcAddress: VALID_ARC_ADDRESS })).toEqual({
      enabled: true,
      address: VALID_ARC_ADDRESS,
    });
  });

  it('accepts the nested circleArc record (persisted last-good payload)', () => {
    expect(
      parseCircleArcGate({ circleArc: { enabled: true, address: VALID_ARC_ADDRESS } }),
    ).toEqual({ enabled: true, address: VALID_ARC_ADDRESS });
  });

  it('drops a malformed stored address instead of listing ARC on it', () => {
    expect(parseCircleArcGate({ circleArcEnabled: true, circleArcAddress: 'bogus' })).toEqual({
      enabled: true,
      address: null,
    });
    expect(parseCircleArcGate({ circleArcEnabled: true, circleArcAddress: 123 })).toEqual({
      enabled: true,
      address: null,
    });
  });
});

describe('resolveCircleDefaultTokens (shared list for both views)', () => {
  const imported: ImportedToken[] = [];
  const registry: RegistryTokenInput[] = [];

  it('returns [] on any chain that is not Arc Mainnet', async () => {
    await expect(resolveCircleDefaultTokens(BNB, imported, registry)).resolves.toEqual([]);
  });

  it('returns EURC / cirBTC on Arc Mainnet, verified, pinned (not discovered)', async () => {
    const rows = await resolveCircleDefaultTokens(ARC, imported, registry);
    expect(rows.map((r) => r.symbol)).toEqual(['EURC', 'cirBTC']);
    for (const r of rows) {
      expect(r.chainId).toBe('arc-mainnet');
      expect(r.verified).toBe(true);
      // Pinned default rows: never `discovered`, so the zero-balance
      // discovered-row pruning can never hide them at $0.00.
      expect(r.discovered).toBeUndefined();
    }
    expect(rows.find((r) => r.symbol === 'EURC')).toMatchObject({
      address: '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1',
      decimals: 6,
      coingeckoId: 'euro-coin',
    });
    expect(rows.find((r) => r.symbol === 'cirBTC')).toMatchObject({
      address: '0x171A4217b86A807A64eB94757Db6849fb4bDbAA0',
      decimals: 8,
      coingeckoId: 'circle-wrapped-btc',
    });
  });

  it('never adds a USDC ERC-20 row — USDC is already the native row', async () => {
    const rows = await resolveCircleDefaultTokens(ARC, imported, registry);
    expect(rows.some((r) => r.symbol === 'USDC')).toBe(false);
  });

  it('skips tokens already listed (registry row or user import) — never duplicated', async () => {
    const already: ImportedToken[] = [
      {
        chainId: 'arc-mainnet',
        address: CIRCLE_EURC_DEF.address,
        symbol: 'EURC',
        name: 'EURC',
        decimals: 6,
        verified: true,
      },
    ];
    const rows = await resolveCircleDefaultTokens(ARC, already, registry);
    expect(rows.map((r) => r.symbol)).toEqual(['cirBTC']);
  });

  it('skips a registry-hidden token', async () => {
    const hidden: RegistryTokenInput[] = [
      {
        chainId: 'arc-mainnet',
        address: CIRCLE_CIRBTC_DEF.address,
        symbol: 'cirBTC',
        decimals: 8,
        verified: true,
        sortOrder: 0,
        hidden: true,
      },
    ];
    const rows = await resolveCircleDefaultTokens(ARC, imported, hidden);
    expect(rows.map((r) => r.symbol)).toEqual(['EURC']);
  });

  it('an admin-unverified registry row removes the verified badge', async () => {
    const unverified: RegistryTokenInput[] = [
      {
        chainId: 'arc-mainnet',
        address: CIRCLE_EURC_DEF.address,
        symbol: 'EURC',
        decimals: 6,
        verified: false,
        sortOrder: 0,
      },
    ];
    const rows = await resolveCircleDefaultTokens(ARC, imported, unverified);
    expect(rows.find((r) => r.symbol === 'EURC')?.verified).toBe(false);
    expect(rows.find((r) => r.symbol === 'cirBTC')?.verified).toBe(true);
  });

  it('the Circle Products switches filter EURC / cirBTC out of the default list', async () => {
    const eurcOff = await resolveCircleDefaultTokens(ARC, imported, registry, undefined, undefined, {
      ...CIRCLE_PRODUCTS_ALL_ON,
      eurc: false,
    });
    expect(eurcOff.map((r) => r.symbol)).toEqual(['cirBTC']);
    const cirbtcOff = await resolveCircleDefaultTokens(ARC, imported, registry, undefined, undefined, {
      ...CIRCLE_PRODUCTS_ALL_ON,
      cirbtc: false,
    });
    expect(cirbtcOff.map((r) => r.symbol)).toEqual(['EURC']);
    const bothOff = await resolveCircleDefaultTokens(ARC, imported, registry, undefined, undefined, {
      ...CIRCLE_PRODUCTS_ALL_ON,
      eurc: false,
      cirbtc: false,
    });
    expect(bothOff).toEqual([]);
    const bothOn = await resolveCircleDefaultTokens(ARC, imported, registry, undefined, undefined, CIRCLE_PRODUCTS_ALL_ON);
    expect(bothOn.map((r) => r.symbol)).toEqual(['EURC', 'cirBTC']);
  });

  it('ARC: off by default, on only with a valid address, metadata read on-chain', async () => {
    const off = await resolveCircleDefaultTokens(ARC, imported, registry, CIRCLE_ARC_GATE_OFF);
    expect(off.some((r) => r.symbol === 'ARC')).toBe(false);

    const on = await resolveCircleDefaultTokens(
      ARC,
      imported,
      registry,
      gate({ enabled: true, address: VALID_ARC_ADDRESS }),
      {
        resolveArcMetadata: async () => ({ symbol: 'ARC', name: 'Arc', decimals: 18 }),
      },
    );
    expect(on.map((r) => r.symbol)).toEqual(['EURC', 'cirBTC', 'ARC']);
    expect(on.find((r) => r.symbol === 'ARC')).toMatchObject({
      address: VALID_ARC_ADDRESS,
      decimals: 18,
      verified: true,
    });
  });

  it('ARC: a malformed address never lists, even with the flag on', async () => {
    const rows = await resolveCircleDefaultTokens(
      ARC,
      imported,
      registry,
      gate({ enabled: true, address: 'bogus' }),
      { resolveArcMetadata: async () => ({ symbol: 'ARC', name: 'Arc', decimals: 18 }) },
    );
    expect(rows.some((r) => r.symbol === 'ARC')).toBe(false);
  });

  it('ARC: an unreadable contract is not listed with guessed metadata', async () => {
    const rows = await resolveCircleDefaultTokens(
      ARC,
      imported,
      registry,
      gate({ enabled: true, address: VALID_ARC_ADDRESS }),
      {
        resolveArcMetadata: async () => {
          throw new Error('no code at address');
        },
      },
    );
    expect(rows.map((r) => r.symbol)).toEqual(['EURC', 'cirBTC']);
  });
});

describe('USYC yield gate (Item 5 — admin-flag-only, default OFF)', () => {
  function yieldGate(over: Partial<CircleUsycYieldGate> = {}): CircleUsycYieldGate {
    return { ...CIRCLE_USYC_YIELD_GATE_OFF, ...over };
  }

  it('pins the verified USYC system contracts on Arc Mainnet', () => {
    // Arc docs + Hashnote USYC docs, 2026-11-29. The Teller is the
    // verified subscribe / redeem contract; the Oracle streams the
    // price; Entitlements allowlists wallets. None of them is ever
    // guessed — a wrong address here would point a flow at a
    // stranger's contract.
    expect(CIRCLE_USYC_TELLER_ARC_MAINNET).toBe('0x51A8CE47dC08ba5CD19c7aa84EA6fD6664f60f9b');
    expect(CIRCLE_USYC_ORACLE_ARC_MAINNET).toBe('0x4BC8d5aCD3d040d2903dD9C5B7048520c6ff537A');
    expect(CIRCLE_USYC_ENTITLEMENTS_ARC_MAINNET).toBe('0xb69ecb156Dc0028198028c501340d5367845ca72');
    expect(USYC_MIN_SUBSCRIPTION_USDC).toBe(100_000);
  });

  it('defaults to OFF with no fields, a null body, or a mistyped flag', () => {
    expect(parseCircleUsycYieldGate({})).toEqual(CIRCLE_USYC_YIELD_GATE_OFF);
    expect(parseCircleUsycYieldGate(null)).toEqual(CIRCLE_USYC_YIELD_GATE_OFF);
    expect(parseCircleUsycYieldGate(undefined)).toEqual(CIRCLE_USYC_YIELD_GATE_OFF);
    expect(parseCircleUsycYieldGate({ circleUsycYieldEnabled: 'yes' })).toEqual(
      CIRCLE_USYC_YIELD_GATE_OFF,
    );
    expect(parseCircleUsycYieldGate({ circleUsycYieldEnabled: 0 })).toEqual(
      CIRCLE_USYC_YIELD_GATE_OFF,
    );
  });

  it('parses the flat /api/sync field, including the numeric 1 form', () => {
    expect(parseCircleUsycYieldGate({ circleUsycYieldEnabled: true })).toEqual({ enabled: true });
    expect(parseCircleUsycYieldGate({ circleUsycYieldEnabled: 1 })).toEqual({ enabled: true });
    expect(parseCircleUsycYieldGate({ circleUsycYieldEnabled: false })).toEqual({ enabled: false });
  });

  it('accepts the nested circleUsycYield record (persisted last-good payload)', () => {
    expect(parseCircleUsycYieldGate({ circleUsycYield: { enabled: true } })).toEqual({
      enabled: true,
    });
  });

  it('is visible ONLY when the flag is on — off, null or undefined never shows the section', () => {
    expect(isCircleUsycYieldVisible(yieldGate({ enabled: true }))).toBe(true);
    expect(isCircleUsycYieldVisible(yieldGate({ enabled: false }))).toBe(false);
    expect(isCircleUsycYieldVisible(CIRCLE_USYC_YIELD_GATE_OFF)).toBe(false);
    expect(isCircleUsycYieldVisible(null)).toBe(false);
    expect(isCircleUsycYieldVisible(undefined)).toBe(false);
  });

  it('the gate carries no on-chain eligibility input — it is admin-flag-only by design', () => {
    // No Entitlements read method could be verified from any
    // authoritative doc (see lib/circleTokens.ts), so the gate must
    // not pretend to check allowlisting: the ONLY input is the flag.
    // If a verified read ever lands, this test is the place that
    // changes — the flag alone must never silently gain a second,
    // unverified input.
    const keys = Object.keys(yieldGate({ enabled: true }));
    expect(keys).toEqual(['enabled']);
  });

  it('no fake data: the unavailable copy carries no APY, rate or percentage anywhere', () => {
    const copy = `${USYC_YIELD_UNAVAILABLE_TITLE} ${USYC_YIELD_UNAVAILABLE_BODY}`;
    expect(copy).not.toMatch(/APY/i);
    expect(copy).not.toMatch(/\d+(\.\d+)?\s*%/);
    expect(copy).not.toMatch(/%/);
    // The only number in the copy is the documented $100,000 minimum
    // investment — an eligibility fact, not a return.
    expect(copy).toMatch(/\$100,000/);
    expect(USYC_YIELD_UNAVAILABLE_BODY).toMatch(/not been confirmed approved/);
    expect(USYC_YIELD_UNAVAILABLE_BODY).toMatch(/not available in this app/);
  });
});
