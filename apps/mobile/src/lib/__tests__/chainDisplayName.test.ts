/**
 * Chain display-name tests — the app never shows "mainnet" / "testnet"
 * to the user. Registry names keep their internal suffix
 * ("Arc Mainnet"); only the DISPLAY name strips it, and when two
 * chains would collide on the stripped name the numeric chain id
 * disambiguates ("Arc (5042)" vs "Arc (5042002)").
 */
import * as fs from 'fs';
import * as path from 'path';
import { CHAINS, getChainDisplayName, stripNetworkTypeSuffix, type ChainConfig } from '../chains';
import { buildNetworkOptions } from '../networkPicker';

const MOBILE = path.resolve(__dirname, '..', '..', '..');
const src = (rel: string): string => fs.readFileSync(path.join(MOBILE, rel), 'utf8');

function chain(over: Partial<ChainConfig>): ChainConfig {
  return {
    id: 'arc-mainnet',
    name: 'Arc Mainnet',
    chainId: 5042,
    kind: 'evm',
    nativeSymbol: 'USDC',
    nativeName: 'USD Coin',
    nativeDecimals: 6,
    exitStablecoin: 'USDC',
    exitStablecoinLabel: 'auto-sell to USDC',
    exitStablecoinAddress: null,
    rpcUrl: 'https://rpc.mainnet.arc.io',
    rpcUrls: ['https://rpc.mainnet.arc.io'],
    explorerUrl: 'https://explorer.arc.io',
    explorerApiUrl: null,
    dexScreenerChainId: 'arc',
    geckoTerminalNetwork: 'arc',
    dex: 'Uniswap V3 (SwapRouter02)',
    vaultContract: null,
    status: 'live',
    active: true,
    ...over,
  } as ChainConfig;
}

describe('stripNetworkTypeSuffix', () => {
  it('strips a trailing Mainnet / Testnet suffix', () => {
    expect(stripNetworkTypeSuffix('Arc Mainnet')).toBe('Arc');
    expect(stripNetworkTypeSuffix('BNB Testnet')).toBe('BNB');
    expect(stripNetworkTypeSuffix('Plasma Mainnet')).toBe('Plasma');
  });

  it('strips a parenthesised (testnet) / (mainnet) suffix', () => {
    expect(stripNetworkTypeSuffix('Arc (testnet)')).toBe('Arc');
    expect(stripNetworkTypeSuffix('Arc (Mainnet)')).toBe('Arc');
  });

  it('leaves names without a network-type suffix unchanged', () => {
    expect(stripNetworkTypeSuffix('Base Sepolia')).toBe('Base Sepolia');
    expect(stripNetworkTypeSuffix('BNB Chain')).toBe('BNB Chain');
    expect(stripNetworkTypeSuffix('Ethereum')).toBe('Ethereum');
    expect(stripNetworkTypeSuffix('Pi Network')).toBe('Pi Network');
  });
});

describe('getChainDisplayName', () => {
  it('shows the stripped name for built-in chains', () => {
    expect(getChainDisplayName(chain({}))).toBe('Arc');
    expect(getChainDisplayName(chain({ id: 'bnb', name: 'BNB Chain', chainId: 56 }))).toBe('BNB Chain');
    expect(getChainDisplayName(chain({ id: 'base', name: 'Base', chainId: 8453 }))).toBe('Base');
  });

  it('strips the suffix on an admin-served testnet chain too', () => {
    const arcTestnet = chain({ id: 'arc-testnet', name: 'Arc Testnet', chainId: 5042002, status: 'testnet', testnet: true });
    expect(getChainDisplayName(arcTestnet, [arcTestnet])).toBe('Arc');
  });

  it('disambiguates a collision with the numeric chain id', () => {
    const list = [
      chain({}),
      chain({ id: 'arc-testnet', name: 'Arc Testnet', chainId: 5042002, status: 'testnet', testnet: true }),
    ];
    expect(getChainDisplayName(list[0], list)).toBe('Arc (5042)');
    expect(getChainDisplayName(list[1], list)).toBe('Arc (5042002)');
  });

  it('does not disambiguate when only one chain has the stripped name', () => {
    expect(getChainDisplayName(chain({}), CHAINS)).toBe('Arc');
  });
});

describe('network picker labels', () => {
  it('no picker label or sub ever contains mainnet / testnet', () => {
    const opts = buildNetworkOptions(CHAINS, 'arc-mainnet');
    for (const o of opts) {
      expect(o.label).not.toMatch(/mainnet|testnet/i);
      expect(o.sub).not.toMatch(/mainnet|testnet/i);
    }
  });

  it('picker rows show only the chain name and its native currency', () => {
    const opts = buildNetworkOptions(CHAINS, 'arc-mainnet');
    const arc = opts.find((o) => o.key === 'arc-mainnet')!;
    expect(arc.label).toBe('Arc');
    expect(arc.sub).toBe('USDC');
    const bnb = opts.find((o) => o.key === 'bnb')!;
    expect(bnb.sub).toBe('BNB');
    const sol = opts.find((o) => o.key === 'solana')!;
    expect(sol.sub).toBe('SOL');
    // No deployment or router status leaks into any row.
    for (const o of opts) {
      expect(o.sub).not.toMatch(/deployed|router|verified/i);
    }
  });

  it('two Arc entries in the picker disambiguate with their chain ids', () => {
    const list = [
      chain({}),
      chain({ id: 'arc-testnet', name: 'Arc Testnet', chainId: 5042002, status: 'testnet', testnet: true }),
    ];
    const opts = buildNetworkOptions(list, 'arc-mainnet');
    expect(opts.map((o) => o.label)).toEqual(['Arc (5042)', 'Arc (5042002)']);
  });
});

describe('mode badge removed', () => {
  it('the Home screen no longer renders a Mainnet / Testnet mode badge', () => {
    const text = src('src/app/(tabs)/index.tsx');
    expect(text).not.toMatch(/Testnet mode|Mainnet mode/);
    expect(text).not.toMatch(/label="Testnet"|label='Testnet'/);
    expect(text).not.toMatch(/networkMode/);
  });

  it('the network sheet no longer explains which networks are shown', () => {
    const text = src('src/components/ui.tsx');
    expect(text).not.toMatch(/networks only|Showing all networks/);
  });
});

describe('silent-text audit — removed infrastructure wording', () => {
  it('no user-facing string in the audited screens names the plumbing', () => {
    // Each pair is [file, forbidden user-facing text]. Code comments
    // and internal identifiers are out of scope here; these are
    // strings the user would have read on screen.
    const cases: [string, string][] = [
      ['src/app/(tabs)/bridge.tsx', 'Circle TokenMessenger'],
      ['src/app/(tabs)/bridge.tsx', 'Circle MessageTransmitter'],
      ['src/app/(tabs)/bridge.tsx', 'Circle CCTP'],
      ['src/app/(tabs)/bridge.tsx', 'Burn transaction'],
      ['src/app/(tabs)/bridge.tsx', 'The burn is confirmed'],
      ['src/app/(tabs)/bridge.tsx', 'Both legs'],
      ['src/app/(tabs)/bridge.tsx', 'Sign & Burn USDC'],
      ['src/app/circle.tsx', 'Smart contract accounts'],
      ['src/app/circle.tsx', 'Gas Station'],
      ['src/app/circle.tsx', 'live Arc RPC balance'],
      ['src/app/circle.tsx', 'EOA wallet'],
      ['src/app/circle.tsx', 'Circle PIN UI'],
      ['src/app/circle.tsx', 'Send via Circle'],
      ['src/app/circle.tsx', 'Circle is not configured'],
      ['src/app/circle.tsx', 'Circle is configured'],
      ['src/app/circle.tsx', 'the keeper'],
      ['src/app/settings.tsx', 'Clear Cache'],
      ['src/app/settings.tsx', 'application cache'],
      ['src/app/settings.tsx', 'transaction signature password'],
      ['src/app/settings.tsx', 'StelixVault contract'],
      ['src/app/(tabs)/swap.tsx', 'DEX router wired'],
      ['src/app/(tabs)/swap.tsx', 'no router verified'],
      ['src/app/(tabs)/swap.tsx', 'Set when the swap is built'],
      ['src/app/(tabs)/swap.tsx', '(on-chain)'],
      ['src/app/(tabs)/vault.tsx', 'Contract holds funds'],
      ['src/app/(tabs)/vault.tsx', 'ERC-20 token'],
      ['src/app/onboarding.tsx', 'EAS only'],
      ['src/app/onboarding.tsx', 'MPC wallet'],
      ['src/app/onboarding.tsx', 'Web3 gateway'],
      ['src/lib/chains.ts', 'Not deployed on this chain yet'],
      ['src/lib/chains.ts', 'Launchpad contracts are not deployed'],
      ['src/app/vault/[id].tsx', 'Vault not deployed on this chain'],
      ['src/app/vault/[id].tsx', 'StelixVault contract'],
      ['src/app/add-liquidity.tsx', 'has not been deployed and registered'],
      ['src/lib/circle.ts', 'Circle backend is not set up yet'],
      ['src/lib/circle.ts', 'admin Worker endpoints'],
      ['src/lib/circle.ts', 'Stelix admin server'],
      ['src/lib/networkPicker.ts', 'Vault not deployed'],
      ['src/lib/networkPicker.ts', 'Router verified'],
    ];
    for (const [file, forbidden] of cases) {
      expect(src(file)).not.toContain(forbidden);
    }
  });
});
