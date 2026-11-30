/**
 * Arc default tokens — the pinned list for the custodial Arc assets
 * view, plus the admin-gated ARC switch (default OFF).
 *
 * Addresses / decimals are the values verified live on Arc Mainnet
 * (chain 5042) via eth_call on 2026-11-29 — these tests pin them so a
 * typo or a wrong-network address (e.g. the Arc TESTNET EURC) fails
 * loudly instead of shipping.
 */
import { getChain } from '../chains';
import type { ImportedToken, RegistryTokenInput } from '../balances';
import {
  ARC_CIRBTC_DEF,
  ARC_DEFAULT_ERC20_DEFS,
  ARC_EURC_DEF,
  ARC_GATE_OFF,
  ARC_USDC_ADDRESS,
  isArcListed,
  isValidArcAddress,
  parseArcGate,
  resolveArcDefaultTokens,
  type ArcGate,
} from '../arcDefaultTokens';

const ARC = getChain('arc-mainnet');
const BNB = getChain('bnb');

const VALID_ARC_ADDRESS = '0x1111111111111111111111111111111111111111';

function gate(over: Partial<ArcGate> = {}): ArcGate {
  return { ...ARC_GATE_OFF, ...over };
}

describe('Arc default token defs (verified Arc Mainnet addresses)', () => {
  it('pins the Arc USDC address and the EURC / cirBTC defs', () => {
    expect(ARC_USDC_ADDRESS).toBe('0x3600000000000000000000000000000000000000');
    expect(ARC_EURC_DEF).toEqual({
      symbol: 'EURC',
      name: 'EURC',
      // NOT the Arc testnet EURC 0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a.
      address: '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1',
      decimals: 6,
      coingeckoId: 'euro-coin',
    });
    expect(ARC_CIRBTC_DEF).toEqual({
      symbol: 'cirBTC',
      name: 'Circle Wrapped Bitcoin',
      address: '0x171A4217b86A807A64eB94757Db6849fb4bDbAA0',
      decimals: 8,
      coingeckoId: 'circle-wrapped-btc',
    });
  });

  it('lists the ERC-20 defaults in order: EURC, cirBTC', () => {
    // The balance-list rows exclude USDC: it is already the native row.
    expect(ARC_DEFAULT_ERC20_DEFS.map((d) => d.symbol)).toEqual(['EURC', 'cirBTC']);
  });
});

describe('ARC gate', () => {
  it('is OFF by default', () => {
    expect(ARC_GATE_OFF).toEqual({ enabled: false, address: null });
    expect(isArcListed(ARC_GATE_OFF)).toBe(false);
    expect(isArcListed(null)).toBe(false);
    expect(isArcListed(undefined)).toBe(false);
  });

  it('lists ARC only when ON with a valid address', () => {
    expect(isArcListed(gate({ enabled: true, address: VALID_ARC_ADDRESS }))).toBe(true);
    expect(isArcListed(gate({ enabled: true, address: null }))).toBe(false);
    expect(isArcListed(gate({ enabled: true, address: '' }))).toBe(false);
    expect(isArcListed(gate({ enabled: true, address: 'not-an-address' }))).toBe(false);
    expect(isArcListed(gate({ enabled: true, address: '0x1234' }))).toBe(false);
    expect(isArcListed(gate({ enabled: false, address: VALID_ARC_ADDRESS }))).toBe(false);
  });

  it('validates ARC addresses', () => {
    expect(isValidArcAddress(VALID_ARC_ADDRESS)).toBe(true);
    expect(isValidArcAddress('0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1')).toBe(true);
    expect(isValidArcAddress(null)).toBe(false);
    expect(isValidArcAddress(undefined)).toBe(false);
    expect(isValidArcAddress('')).toBe(false);
    expect(isValidArcAddress('0xZZZZ111111111111111111111111111111111111')).toBe(false);
    expect(isValidArcAddress('1111111111111111111111111111111111111111')).toBe(false);
  });
});

describe('parseArcGate', () => {
  it('defaults to OFF with no address', () => {
    expect(parseArcGate({})).toEqual(ARC_GATE_OFF);
    expect(parseArcGate(null)).toEqual(ARC_GATE_OFF);
    expect(parseArcGate(undefined)).toEqual(ARC_GATE_OFF);
  });

  it('parses the flat /api/sync fields', () => {
    expect(parseArcGate({ circleArcEnabled: true, circleArcAddress: VALID_ARC_ADDRESS })).toEqual({
      enabled: true,
      address: VALID_ARC_ADDRESS,
    });
    expect(parseArcGate({ circleArcEnabled: 1, circleArcAddress: VALID_ARC_ADDRESS })).toEqual({
      enabled: true,
      address: VALID_ARC_ADDRESS,
    });
  });

  it('accepts the nested circleArc record (persisted last-good payload)', () => {
    expect(
      parseArcGate({ circleArc: { enabled: true, address: VALID_ARC_ADDRESS } }),
    ).toEqual({ enabled: true, address: VALID_ARC_ADDRESS });
  });

  it('drops a malformed stored address instead of listing ARC on it', () => {
    expect(parseArcGate({ circleArcEnabled: true, circleArcAddress: 'bogus' })).toEqual({
      enabled: true,
      address: null,
    });
    expect(parseArcGate({ circleArcEnabled: true, circleArcAddress: 123 })).toEqual({
      enabled: true,
      address: null,
    });
  });
});

describe('resolveArcDefaultTokens (pinned list for the custodial Arc view)', () => {
  const imported: ImportedToken[] = [];
  const registry: RegistryTokenInput[] = [];

  it('returns [] on any chain that is not Arc Mainnet', async () => {
    await expect(resolveArcDefaultTokens(BNB, imported, registry)).resolves.toEqual([]);
  });

  it('returns EURC / cirBTC on Arc Mainnet, verified, pinned (not discovered)', async () => {
    const rows = await resolveArcDefaultTokens(ARC, imported, registry);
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
    const rows = await resolveArcDefaultTokens(ARC, imported, registry);
    expect(rows.some((r) => r.symbol === 'USDC')).toBe(false);
  });

  it('skips tokens already listed (registry row or user import) — never duplicated', async () => {
    const already: ImportedToken[] = [
      {
        chainId: 'arc-mainnet',
        address: ARC_EURC_DEF.address,
        symbol: 'EURC',
        name: 'EURC',
        decimals: 6,
        verified: true,
      },
    ];
    const rows = await resolveArcDefaultTokens(ARC, already, registry);
    expect(rows.map((r) => r.symbol)).toEqual(['cirBTC']);
  });

  it('skips a registry-hidden token', async () => {
    const hidden: RegistryTokenInput[] = [
      {
        chainId: 'arc-mainnet',
        address: ARC_CIRBTC_DEF.address,
        symbol: 'cirBTC',
        decimals: 8,
        verified: true,
        sortOrder: 0,
        hidden: true,
      },
    ];
    const rows = await resolveArcDefaultTokens(ARC, imported, hidden);
    expect(rows.map((r) => r.symbol)).toEqual(['EURC']);
  });

  it('an admin-unverified registry row removes the verified badge', async () => {
    const unverified: RegistryTokenInput[] = [
      {
        chainId: 'arc-mainnet',
        address: ARC_EURC_DEF.address,
        symbol: 'EURC',
        decimals: 6,
        verified: false,
        sortOrder: 0,
      },
    ];
    const rows = await resolveArcDefaultTokens(ARC, imported, unverified);
    expect(rows.find((r) => r.symbol === 'EURC')?.verified).toBe(false);
    expect(rows.find((r) => r.symbol === 'cirBTC')?.verified).toBe(true);
  });

  it('ARC: off by default, on only with a valid address, metadata read on-chain', async () => {
    const off = await resolveArcDefaultTokens(ARC, imported, registry, ARC_GATE_OFF);
    expect(off.some((r) => r.symbol === 'ARC')).toBe(false);

    const on = await resolveArcDefaultTokens(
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
    const rows = await resolveArcDefaultTokens(
      ARC,
      imported,
      registry,
      gate({ enabled: true, address: 'bogus' }),
      { resolveArcMetadata: async () => ({ symbol: 'ARC', name: 'Arc', decimals: 18 }) },
    );
    expect(rows.some((r) => r.symbol === 'ARC')).toBe(false);
  });

  it('ARC: an unreadable contract is not listed with guessed metadata', async () => {
    const rows = await resolveArcDefaultTokens(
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
