/**
 * Logos-everywhere audit — every token and chain named on an owned
 * surface shows its logo beside it (TokenLogo, existing resolution).
 * Import Token chain chips are LOGO ONLY: no text labels at all.
 * Source checks, following the appshell.test.ts pattern (Jest here is
 * node-only for pure logic, so presence is pinned by reading sources).
 */
import * as fs from 'fs';
import * as path from 'path';
import { CHAINS } from '../chains';
import { buildNetworkOptions } from '../networkPicker';

const MOBILE = path.resolve(__dirname, '..', '..', '..');

function src(rel: string): string {
  return fs.readFileSync(path.join(MOBILE, rel), 'utf8');
}

describe('Import Token chain chips are logo-only', () => {
  const text = src('src/app/import-token.tsx');
  it('renders a TokenLogo (native asset, address empty) per chain chip, no chip text', () => {
    expect(text).toMatch(/<TokenLogo chainId=\{c\.id\} address="" symbol=\{c\.nativeSymbol\}/);
    expect(text).not.toMatch(/chainChipText/);
    // No visible text inside the chips: the chain name appears only
    // as the chip's accessibility label (screen readers), never as
    // rendered text — the label call sits on accessibilityLabel, not
    // in a <Text>.
    const chipBlock = text.slice(
      text.indexOf('style={styles.chainRow}'),
      text.indexOf('</ScrollView>', text.indexOf('style={styles.chainRow}')),
    );
    expect(chipBlock).not.toMatch(/<Text/);
  });
  it('keeps an accessible name per chip without showing text', () => {
    expect(text).toMatch(/accessibilityLabel=\{getChainDisplayName\(c, usableChains\)\}/);
  });
  it('shows no network-type words on the screen', () => {
    expect(text).not.toMatch(/\bMainnet\b|\bTestnet\b/);
  });
  it('keeps search, toggles, hidden-tokens list and the hide explanation', () => {
    expect(text).toMatch(/Hidden tokens/);
    expect(text).toMatch(/Turning a token off hides it from My Assets/);
    expect(text).toMatch(/it will not reappear on refresh/);
    expect(text).toMatch(/<Switch/);
  });
  it('token result rows keep their token logos', () => {
    expect(text).toMatch(/<TokenLogo chainId=\{row\.chainId\}/);
    // The preview logo is written across two lines.
    expect(text).toMatch(/<TokenLogo\s+chainId=\{preview\.chainId\}/);
  });
});

describe('chain picker rows carry a logo', () => {
  it('every network option carries its chain-logo identity', () => {
    for (const o of buildNetworkOptions(CHAINS, 'arc-mainnet')) {
      expect(o.logoChainId).toBe(o.key);
      expect(o.logoSymbol).toBe(CHAINS.find((c) => c.id === o.key)!.nativeSymbol);
    }
  });
  it('OptionSheet renders a TokenLogo when an option has one, dot otherwise', () => {
    const ui = src('src/components/ui.tsx');
    expect(ui).toMatch(/o\.logo \? \(/);
    expect(ui).toMatch(/<TokenLogo chainId=\{o\.logo\.chainId\} address="" symbol=\{o\.logo\.symbol\}/);
    expect(ui).toMatch(/logo: \{ chainId: o\.logoChainId, symbol: o\.logoSymbol \}/);
  });
});

describe('logo audit — owned surfaces', () => {
  it('Home: My Assets rows (TokenRow), Watchlist rows and the portfolio chain pill show logos', () => {
    const home = src('src/app/(tabs)/index.tsx');
    expect(home).toMatch(/<TokenRow/);
    expect(home).toMatch(/<TokenLogo chainId=\{w\.chainId\}/);
    expect(home).toMatch(/<TokenLogo chainId=\{chain\.id\} address="" symbol=\{chain\.nativeSymbol\}/);
    const row = src('src/components/TokenRow.tsx');
    expect(row).toMatch(/<TokenLogo chainId=\{token\.chainId\} address=\{token\.address\}/);
    expect(row).toMatch(/<TokenLogo chainId=\{lock\.chainId\} address=\{lock\.tokenAddress\}/);
  });
  it('token detail: token logo plus a chain-logo badge', () => {
    const detail = src('src/app/token/[symbol].tsx');
    expect(detail).toMatch(/<TokenLogo chainId=\{chainId\} address=\{address\}/);
    expect(detail).toMatch(/<TokenLogo chainId=\{chainId\} address="" symbol=\{tokenChain\.nativeSymbol\}/);
  });
  it('chain switcher (AppHeader pill) and Receive pill show the chain logo', () => {
    expect(src('src/components/AppShell.tsx')).toMatch(
      /<TokenLogo chainId=\{chain\.id\} address="" symbol=\{chain\.nativeSymbol\}/,
    );
    expect(src('src/app/receive.tsx')).toMatch(
      /<TokenLogo chainId=\{displayChain\.id\} address="" symbol=\{displayChain\.nativeSymbol\}/,
    );
  });
  it('Vault hub: lock cards and the Choose-a-token picker rows show token logos', () => {
    const vault = src('src/app/(tabs)/vault.tsx');
    expect(vault).toMatch(/<LockCard/);
    expect(vault).toMatch(/<TokenLogo chainId=\{t\.chainId\} address=\{t\.address\}/);
  });
  it('lock detail: token logo plus chain logo beside the chain name', () => {
    const detail = src('src/app/vault/[id].tsx');
    expect(detail).toMatch(/<TokenLogo chainId=\{lock\.chainId\} address=\{lock\.tokenAddress\}/);
    expect(detail).toMatch(/<TokenLogo chainId=\{lock\.chainId\} address="" symbol=\{chain\.nativeSymbol\}/);
  });
  it('transaction detail: hero token logo and chain logo on the Network row', () => {
    const tx = src('src/app/tx/[hash].tsx');
    expect(tx).toMatch(/<TokenLogo chainId=\{heroToken\.chainId\} address=\{heroToken\.address\}/);
    expect(tx).toMatch(/<TokenLogo chainId=\{chain\.id\} address="" symbol=\{chain\.nativeSymbol\}/);
  });
  it('notifications: derived lock alerts show the lock token logo; stored rows keep the bell', () => {
    const n = src('src/app/notifications.tsx');
    expect(n).toMatch(/<TokenLogo chainId=\{n\.chainId\} address=\{n\.tokenAddress\}/);
    expect(n).toMatch(/<Bell size/);
    expect(src('src/lib/notifications.ts')).toMatch(/chainId: lock\.chainId, tokenAddress: lock\.tokenAddress/);
  });
  it('Add Liquidity: pair header, both amount inputs, the done summary and the review row show token logos', () => {
    const liq = src('src/app/add-liquidity.tsx');
    expect(liq).toMatch(/<TokenLogo chainId=\{POOL_CHAIN_ID\} address=\{poolToken\.address\} symbol=\{poolToken\.symbol\}/);
    expect(liq).toMatch(/<TokenLogo chainId=\{POOL_CHAIN_ID\} address=\{quoteToken\.address\} symbol=\{quoteToken\.symbol\}/);
  });
  it('Circle wallet: Network line shows the chain logo', () => {
    expect(src('src/app/circle.tsx')).toMatch(
      /<TokenLogo chainId=\{arc\.id\} address="" symbol=\{arc\.nativeSymbol\}/,
    );
  });
});
