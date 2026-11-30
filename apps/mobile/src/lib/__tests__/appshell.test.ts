/**
 * AppShell audit — regression test for the shared AppHeader + BottomNav
 * (2026-11-28).
 *
 * Tab screens render AppHeader (wallet pill left, chain pill right,
 * exactly like Home's topRow) and the native tab bar. Stack screens
 * outside the tab navigator render NO AppHeader — just a minimal back
 * chevron (their own ChevronLeft or ScreenHeader with onBack) — plus
 * the same 5-tab BottomNav. Source checks, following the
 * safe-area-audit / keyboard-ux pattern (Jest here is node-only for
 * pure logic, so presence/behaviour is pinned by reading the screen
 * and component sources).
 */
import * as fs from 'fs';
import * as path from 'path';

const MOBILE = path.resolve(__dirname, '..', '..', '..');
const COMPONENTS = path.join(MOBILE, 'src', 'components');
const APP = path.join(MOBILE, 'src', 'app');

function src(rel: string): string {
  return fs.readFileSync(path.join(MOBILE, rel), 'utf8');
}

const SHELL = 'src/components/AppShell.tsx';

/** Tab-group screens: AppHeader only (the native tab bar already shows). */
const TAB_SCREENS = ['src/app/(tabs)/swap.tsx', 'src/app/(tabs)/bridge.tsx', 'src/app/(tabs)/vault.tsx'];
/** Stack screens: NO AppHeader — minimal back chevron only (own
 *  ChevronLeft, or ScreenHeader with onBack) + BottomNav. This is the
 *  rule for every stack screen since 2026-11-28 (the user asked the
 *  wallet/chain header off the stack screens); the token detail
 *  screen follows the same rule, plus the floating BUY/SELL bar — see
 *  the 'token detail header' tests below.
 *  EXCEPTION: wallet-setup (the Import / Create wallet page) has NO
 *  BottomNav since 2026-11-30 — the user asked the menu off that page;
 *  it is pinned by the 'wallet-setup has no bottom menu' test below. */
const STACK_SCREENS = [
  'src/app/send.tsx',
  'src/app/receive.tsx',
  'src/app/tx/[hash].tsx',
  'src/app/notifications.tsx',
  'src/app/vault/[id].tsx',
  'src/app/discipline.tsx',
  'src/app/import-token.tsx',
];
const TOKEN_DETAIL = 'src/app/token/[symbol].tsx';

describe('AppShell exports', () => {
  it('exports AppHeader and BottomNav under exactly those names', () => {
    const text = src(SHELL);
    expect(text).toMatch(/export function AppHeader\(\{ showBack \}: \{ showBack\?: boolean \}\)/);
    expect(text).toMatch(/export function BottomNav\(\)/);
  });

  it('AppHeader renders the wallet pill + chain pill and opens the existing NetworkSheet', () => {
    const text = src(SHELL);
    expect(text).toContain('NetworkSheet');
    expect(text).toContain('setNetOpen(true)');
    // The pill shows the custodial wallet's address; the chain pill
    // is always the picker — there is no second wallet kind.
    expect(text).toContain('shortAddress(displayAddress');
    expect(text).toContain('const displayAddress = address;');
    expect(text).not.toContain('isCircleActive');
    expect(text).not.toContain('useCircleWalletOptional');
    expect(text).toContain("useApp()");
  });

  it('AppHeader builds the Wallets sheet from useApp + Clipboard copy of the active address', () => {
    const text = src(SHELL);
    expect(text).toMatch(/wallets, activeWalletId, switchWallet, removeWallet/);
    expect(text).toContain('Clipboard.setStringAsync(w.address)');
    expect(text).toContain('switchWallet(w.id)');
    expect(text).toContain('removeWallet(w.id)');
    expect(text).toContain("router.push('/wallet-setup')");
  });

  it('with showBack the header renders a back chevron that calls router.back()', () => {
    const text = src(SHELL);
    expect(text).toContain('ChevronLeft');
    expect(text).toMatch(/showBack \? \(/);
    expect(text).toContain('router.back()');
  });

  it('BottomNav has the same 5 tabs, icons, colours and height as the native tab bar', () => {
    const text = src(SHELL);
    for (const label of ['Home', 'Bridge', 'Discover', 'History', 'Settings']) {
      expect(text).toContain(`label: '${label}'`);
    }
    expect(text).not.toContain("label: 'Swap'");
    for (const icon of ['Home', 'ArrowLeftRight', 'Compass', 'History', 'Settings as SettingsIcon']) {
      expect(text).toContain(icon);
    }
    expect(text).toMatch(/height:\s*68 \+ insets\.bottom/);
    expect(text).toMatch(/paddingBottom:\s*6 \+ insets\.bottom/);
    expect(text).toContain('COLORS.navy');
    expect(text).toContain('COLORS.textMuted');
    expect(text).toContain('usePathname()');
    expect(text).toContain("router.push(route)");
  });

  it('the active pill never touches its label: 6px gap on both bars, tight mint glow (2026-11-30)', () => {
    // The 2026-11-30 menu redesign shipped a 2px label gap and a
    // radius-8 mint glow; the glow's blur spread ~10px below the
    // pill and washed over the top of the active label's letters
    // (browser proof 18d85211). The pill box itself never touched
    // the label — the shadow did. Pin both numbers so the class
    // cannot regress silently: gap 6px > glow reach ~5px.
    const shell = src(SHELL);
    expect(shell).toMatch(/navLabel:\s*\{\s*fontSize:\s*11,\s*fontWeight:\s*'700',\s*marginTop:\s*6\s*\}/);
    const tabs = src('src/app/(tabs)/_layout.tsx');
    expect(tabs).toMatch(/tabBarLabelStyle:\s*\{\s*fontSize:\s*11,\s*fontWeight:\s*'700',\s*marginTop:\s*6\s*\}/);
    expect(tabs).toMatch(/height:\s*68 \+ insets\.bottom/);
    const icon = src('src/components/TabIcon.tsx');
    expect(icon).toMatch(/shadowRadius:\s*4/);
    expect(icon).toMatch(/shadowOffset:\s*\{\s*height:\s*1,\s*width:\s*0\s*\}/);
    expect(icon).toMatch(/shadowOpacity:\s*0\.35/);
  });

  it('AppShell never mentions the admin, sync or infrastructure to the user', () => {
    const text = src(SHELL);
    expect(text).not.toMatch(/\badmin\b/i);
    expect(text).not.toMatch(/\bsync\b/i);
  });
});

describe('AppShell wrapping', () => {
  it.each(TAB_SCREENS)('%s renders AppHeader', (file) => {
    expect(src(file)).toContain('<AppHeader');
  });

  it.each(TAB_SCREENS)('%s has AppHeader only — no BottomNav (native tab bar shows)', (file) => {
    expect(src(file)).not.toContain('BottomNav');
  });

  it.each(STACK_SCREENS)('%s has no AppHeader — back chevron only, plus BottomNav', (file) => {
    const text = src(file);
    expect(text).not.toContain('<AppHeader');
    expect(text).not.toContain('AppHeader');
    expect(text).toContain('<BottomNav />');
    // The back action exists on every stack screen (own ChevronLeft,
    // or ScreenHeader with onBack which renders the chevron).
    expect(text).toContain('router.back()');
  });

  it('wallet-setup has no bottom menu (removed 2026-11-30) — back chevron only', () => {
    const text = src('src/app/wallet-setup.tsx');
    expect(text).not.toContain('BottomNav');
    expect(text).toContain('router.back()');
  });

  it('stack screens carry their own back chevron (ChevronLeft or ScreenHeader onBack)', () => {
    for (const file of STACK_SCREENS) {
      const text = src(file);
      expect(text.includes('ChevronLeft') || text.includes('ScreenHeader')).toBe(true);
    }
  });

  it('token detail follows the same stack rule: minimal back chevron only, no AppHeader, BottomNav kept', () => {
    const text = src(TOKEN_DETAIL);
    expect(text).not.toContain('<AppHeader');
    expect(text).not.toContain('AppHeader');
    expect(text).toContain('ChevronLeft');
    expect(text).toContain('router.back()');
    expect(text).toContain('<BottomNav />');
  });

  it('token detail has a floating BUY/SELL bar above the bottom nav, prefilled to Swap via USDC', () => {
    const text = src(TOKEN_DETAIL);
    expect(text).toContain('tradeBar');
    expect(text).toContain('BUY');
    expect(text).toContain('SELL');
    expect(text).toContain("pathname: '/swap'");
    expect(text).toContain("from: 'USDC', to: sym");
    expect(text).toContain("from: sym, to: 'USDC'");
  });
});

describe('swap screen: chain switch + slippage pill', () => {
  it('has no own chain switch button or NetworkSheet — the header provides it', () => {
    const text = src('src/app/(tabs)/swap.tsx');
    expect(text).not.toContain('chainBtn');
    expect(text).not.toContain('NetworkSheet');
    expect(text).not.toContain('netOpen');
  });

  it('slippage is a readable pill chip, not the clipped 9px badge', () => {
    const text = src('src/app/(tabs)/swap.tsx');
    expect(text).not.toContain('slipBadge');
    expect(text).toContain('Slippage {slippage}%');
    expect(text).toContain('slipPill');
  });
});

describe('text removal in AppShell files', () => {
  it('no RiskNote render remains in the wrapped screens', () => {
    for (const file of [...TAB_SCREENS, ...STACK_SCREENS, TOKEN_DETAIL]) {
      expect(src(file)).not.toContain('RiskNote');
    }
  });

  it('swap has no execNote paragraph', () => {
    const text = src('src/app/(tabs)/swap.tsx');
    expect(text).not.toContain('execNote');
    expect(text).not.toContain('Executes on PancakeSwap V2');
  });

  it('send signModal request has no warning field (the form already shows the hint)', () => {
    const text = src('src/app/send.tsx');
    expect(text).not.toMatch(/warning:\s*'/);
    // The form hint itself stays.
    expect(text).toContain('New-address warning: always double-check the first and last characters.');
  });

  it('real error and empty states were kept, not removed with the RiskNotes', () => {
    expect(src('src/app/(tabs)/swap.tsx')).toContain('formError');
    expect(src('src/app/(tabs)/vault.tsx')).toContain('No locks yet');
    expect(src('src/app/send.tsx')).toContain('Nothing to send yet');
    expect(src('src/app/token/[symbol].tsx')).toContain('Token not found');
  });
});

describe('Wallets sheet: custodial wallets only', () => {
  it('the sheet lists the saved wallets with a switch + copy-tap, and nothing else', () => {
    const text = src(SHELL);
    expect(text).toContain('wallets.map((w, i) => {');
    expect(text).toMatch(/const isActive = w\.id === activeWalletId;/);
    expect(text).toContain('switchWallet(w.id)');
    expect(text).toContain('Clipboard.setStringAsync(w.address)');
  });

  it('no second wallet kind: no Circle row, no kind switch, no link to /circle', () => {
    const text = src(SHELL);
    expect(text).not.toContain('Circle wallet');
    expect(text).not.toContain('hasCircleWallet');
    expect(text).not.toContain('isCircleActive');
    expect(text).not.toContain('setActiveWalletKind');
    expect(text).not.toContain("router.push('/circle')");
    expect(text).not.toContain('Arc only');
  });

  it('the chain pill is always the picker — never a fixed badge', () => {
    const text = src(SHELL);
    expect(text).toContain('<Pressable style={styles.netPill} onPress={() => setNetOpen(true)}>');
    expect(text).not.toMatch(/{\(isCircleActive \|\| circleWalletsLoading\) \? \(/);
    expect(text).not.toContain('circleWalletsLoading');
  });
});
