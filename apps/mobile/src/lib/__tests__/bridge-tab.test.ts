/**
 * Bridge tab — the bottom nav shows Bridge (not Swap), Swap stays a
 * reachable route. Source checks, following the appshell / safe-area
 * audit pattern (Jest here is node-only, so presence/behaviour is
 * pinned by reading the screen and layout sources).
 */
import * as fs from 'fs';
import * as path from 'path';

const MOBILE = path.resolve(__dirname, '..', '..', '..');

function src(rel: string): string {
  return fs.readFileSync(path.join(MOBILE, rel), 'utf8');
}

const TABS_LAYOUT = 'src/app/(tabs)/_layout.tsx';
const BRIDGE = 'src/app/(tabs)/bridge.tsx';
const SWAP = 'src/app/(tabs)/swap.tsx';
const SHELL = 'src/components/AppShell.tsx';
const ROOT_LAYOUT = 'src/app/_layout.tsx';

describe('bottom nav: Bridge replaces Swap', () => {
  it('the native tab bar has a Bridge tab and no Swap tab', () => {
    const text = src(TABS_LAYOUT);
    expect(text).toContain('name="bridge"');
    expect(text).toContain("title: 'Bridge'");
    expect(text).not.toMatch(/name="swap"[^>]*title:\s*'Swap'/);
    expect(text).not.toContain("title: 'Swap'");
    expect(text).not.toContain('CCTP');
  });

  it('the other tabs are unchanged: Home, Discover, History, Settings', () => {
    const text = src(TABS_LAYOUT);
    for (const title of ["title: 'Home'", "title: 'Discover'", "title: 'History'", "title: 'Settings'"]) {
      expect(text).toContain(title);
    }
  });

  it('the stack-screen BottomNav mirrors the tab bar: Bridge, not Swap', () => {
    const text = src(SHELL);
    expect(text).toContain("label: 'Bridge'");
    expect(text).toContain("route: '/(tabs)/bridge'");
    expect(text).not.toContain("label: 'Swap'");
    expect(text).not.toContain("route: '/(tabs)/swap'");
  });

  it('the bridge screen lives in the tab group and follows the tab rule', () => {
    expect(fs.existsSync(path.join(MOBILE, BRIDGE))).toBe(true);
    expect(fs.existsSync(path.join(MOBILE, 'src/app/bridge.tsx'))).toBe(false);
    const text = src(BRIDGE);
    expect(text).toContain('<AppHeader');
    expect(text).not.toContain('BottomNav');
    expect(text).not.toContain('ScreenHeader');
  });

  it('no stale /bridge stack route remains', () => {
    expect(src(ROOT_LAYOUT)).not.toContain('name="bridge"');
    expect(src(SWAP)).not.toContain("'/bridge'");
  });
});

describe('Bridge selectors: stacked chain + USDC logos on both sides', () => {
  it('the bridge screen renders real logos via TokenLogo, not text only', () => {
    const text = src(BRIDGE);
    expect(text).toContain("import { TokenLogo } from '../../components/TokenLogo'");
    expect(text).toContain('BridgeChainLogos');
  });

  it('each side shows the chain logo big with the USDC logo as a small overlaid badge', () => {
    const text = src(BRIDGE);
    // Big logo: the chain's native asset (address '' = native logo).
    expect(text).toContain('address=""');
    // Small badge: the chain's native USDC contract, labelled USDC.
    expect(text).toContain('address={chain.usdcAddress}');
    expect(text).toContain('symbol="USDC"');
    // The badge is overlaid on the corner of the big logo, not beside it.
    expect(text).toContain('logoBadge');
    expect(text).toMatch(/logoBadge: \{[^}]*position: 'absolute'/);
  });

  it('both the From and the To card use the stacked logos', () => {
    const text = src(BRIDGE);
    expect(text).toContain('<BridgeChainLogos chain={source}');
    expect(text).toContain('<BridgeChainLogos chain={dest}');
    // The chain picker rows show the same stack.
    expect(text).toContain('<BridgeChainLogos chain={c}');
  });

  it('each side names its chain beside the logos via the display helper', () => {
    const text = src(BRIDGE);
    expect(text).toContain('getChainDisplayName(source, availableChains)');
    expect(text).toContain('getChainDisplayName(dest, availableChains)');
    // The helper strips network-type words, so no chain is labelled
    // Mainnet/Testnet anywhere on the screen.
    expect(text).not.toContain('Mainnet');
    expect(text).not.toContain('Testnet');
  });
});

describe('Swap stays reachable without a tab', () => {
  it('Swap is still a route, hidden from the tab bar like Vault', () => {
    const text = src(TABS_LAYOUT);
    expect(fs.existsSync(path.join(MOBILE, SWAP))).toBe(true);
    expect(text).toContain('name="swap"');
    expect(text).toContain('href: null');
  });

  it('Home quick actions still open Swap', () => {
    expect(src('src/app/(tabs)/index.tsx')).toContain("router.push('/(tabs)/swap')");
  });

  it('token-detail BUY/SELL still prefills Swap via route params', () => {
    const text = src('src/app/token/[symbol].tsx');
    expect(text).toContain("pathname: '/(tabs)/swap'");
    expect(text).toContain("from: 'USDC', to: sym");
    expect(text).toContain("from: sym, to: 'USDC'");
  });

  it('the Swap screen no longer carries the redundant bridge button', () => {
    const text = src(SWAP);
    expect(text).not.toContain('Bridge USDC to another chain');
    expect(text).not.toContain("'/bridge'");
  });
});
