/**
 * Keyboard UX audit — regression test for the 2026-11-27 fixes:
 * (1) the Wallets sheet has ONE Import / Create wallet entry, opening
 *     a page with exactly two buttons (Create new / Import existing);
 * (2) the keyboard must never cover the input being typed in any modal,
 *     sheet or input screen; (3) the Import Token contract-address
 *     textbox must stay visible while typing.
 *
 * Source checks, following the safe-area-audit pattern (Jest here is
 * node-only for pure logic, so presence/behaviour is pinned by reading
 * the screen and component sources).
 */
import * as fs from 'fs';
import * as path from 'path';

const MOBILE = path.resolve(__dirname, '..', '..', '..');
const APP = path.join(MOBILE, 'src', 'app');
const COMPONENTS = path.join(MOBILE, 'src', 'components');

function src(rel: string): string {
  return fs.readFileSync(path.join(MOBILE, rel), 'utf8');
}

const INPUT_SCREENS = [
  'src/app/create.tsx',
  'src/app/import.tsx',
  'src/app/send.tsx',
  'src/app/(tabs)/swap.tsx',
  'src/app/settings.tsx',
  'src/app/unlock.tsx',
  'src/app/(tabs)/discover.tsx',
  'src/app/token/[symbol].tsx',
];

describe('keyboard UX: Wallets sheet has one Import / Create wallet entry', () => {
  // The Wallets sheet lives in AppShell (AppHeader), which Home renders —
  // the sheet moved out of Home with the shared header.
  it('AppHeader Wallets sheet has a single "Import / Create wallet" row routing to /wallet-setup, and no Switch/Create rows', () => {
    const text = src('src/components/AppShell.tsx');
    expect(text).toContain('Import / Create wallet');
    expect(text).toMatch(/router\.push\('\/wallet-setup'\)/);
    expect(text).not.toContain('Switch Wallet');
    expect(text).not.toContain('Create New Wallet');
  });

  it('the wallet-setup page has two options: Create new wallet (-> /create) and Import existing wallet (-> /import)', () => {
    expect(fs.existsSync(path.join(APP, 'wallet-setup.tsx'))).toBe(true);
    const text = src('src/app/wallet-setup.tsx');
    expect(text).toContain('Create new wallet');
    expect(text).toMatch(/router\.push\('\/create'\)/);
    expect(text).toContain('Import existing wallet');
    expect(text).toMatch(/router\.push\('\/import'\)/);
    // No third wallet kind: the page is custodial-only.
    expect(text).not.toContain('Circle wallet');
    expect(text).not.toMatch(/router\.push\('\/circle'\)/);
  });

  it('both options carry the same add-alongside warning (nothing is replaced)', () => {
    const text = src('src/app/wallet-setup.tsx');
    expect(text).toMatch(/New wallets are added alongside your existing ones — nothing is replaced/);
    expect(text).toMatch(/back up its seed phrase first/);
  });

  it('/create is a real route with the full Create flow (not a shortcut)', () => {
    expect(fs.existsSync(path.join(APP, 'create.tsx'))).toBe(true);
    const text = src('src/app/create.tsx');
    expect(text).toContain('Generate Keys');
    expect(text).toContain('I have saved my seed phrase');
    expect(text).toContain('Continue to Wallet');
  });
});

describe('keyboard UX: BottomSheet lifts above the keyboard', () => {
  it('BottomSheet wraps its content in KeyboardAvoidingView', () => {
    const text = src('src/components/ui.tsx');
    expect(text).toContain('KeyboardAvoidingView');
    expect(text).toMatch(/behavior=\{Platform\.OS === 'ios' \? 'padding' : 'height'\}/);
  });

  it('BottomSheet shrinks when the keyboard shows and scrolls to the end', () => {
    const text = src('src/components/ui.tsx');
    expect(text).toContain('keyboardDidShow');
    expect(text).toContain('keyboardDidHide');
    expect(text).toContain('scrollToEnd');
  });

  it('BottomSheet backdrop is still a sibling behind the sheet (taps inside a textbox never close it)', () => {
    const text = src('src/components/ui.tsx');
    expect(text).toContain('<Pressable style={StyleSheet.absoluteFill} onPress={onClose}');
    // The sheet View is a sibling after the backdrop Pressable, not inside it.
    const backdrop = text.indexOf('sheetBackdrop');
    const sheet = text.indexOf('styles.sheet,');
    expect(backdrop).toBeGreaterThan(-1);
    expect(sheet).toBeGreaterThan(backdrop);
  });

  it('AuthModal password input uses the Go key to sign', () => {
    const text = src('src/components/AuthModal.tsx');
    expect(text).toContain('returnKeyType="go"');
    expect(text).toContain('<BottomSheet');
  });
});

describe('keyboard UX: every input screen avoids the keyboard', () => {
  it.each(INPUT_SCREENS)('%s wraps its content in KeyboardAvoidingView', (rel) => {
    const text = src(rel);
    expect(text).toContain('KeyboardAvoidingView');
    expect(text).toMatch(/behavior=\{Platform\.OS === 'ios' \? 'padding' : 'height'\}/);
  });

  // Unlock has no ScrollView (its root View is wrapped in KAV directly),
  // so there is nothing to put keyboardShouldPersistTaps on there.
  it.each(INPUT_SCREENS.filter((f) => f !== 'src/app/unlock.tsx'))(
    '%s keeps taps working while the keyboard is open',
    (rel) => {
      const text = src(rel);
      expect(text).toContain('keyboardShouldPersistTaps="handled"');
    },
  );
});

describe('keyboard UX: Import Token search stays visible', () => {
  // The import flow moved out of Home's BottomSheet into the full-screen
  // /import-token route: the search box sits at the top of a ScrollView
  // (the keyboard cannot cover it) and the preview card renders above
  // its Activate button.
  it('the search box dismisses the keyboard with Search and taps keep working while it is open', () => {
    const text = src('src/app/import-token.tsx');
    expect(text).toContain('returnKeyType="search"');
    expect(text).toContain('keyboardShouldPersistTaps="handled"');
  });

  it('the preview card is still rendered with the Activate button below it', () => {
    const text = src('src/app/import-token.tsx');
    expect(text).toContain('previewCard');
    expect(text).toContain('Import Token');
    expect(text).toContain('activateBtn');
  });
});

describe('unlock screen: an empty password is never "Wrong password"', () => {
  // The old bullet placeholder ("••••••••") rendered as 8 dots on web,
  // visually indistinguishable from a pre-filled 8-character password —
  // a tap on an empty field read as a wrong-password failure.
  it('the password field shows a text placeholder, never bullets, and never autofills', () => {
    const text = src('src/app/unlock.tsx');
    expect(text).toContain('placeholder="Enter your password"');
    expect(text).not.toContain('••••••••');
    expect(text).toContain('autoComplete="off"');
  });

  it('an empty tap shows its own message and does not count as a failed attempt', () => {
    const text = src('src/app/unlock.tsx');
    expect(text).toContain('Enter your password first.');
    // The empty check runs before the length check and returns
    // without registerFail, so an empty tap never feeds the lockout.
    const emptyIdx = text.indexOf('password.length === 0');
    const failIdx = text.indexOf("registerFail('Wrong password");
    expect(emptyIdx).toBeGreaterThan(-1);
    expect(failIdx).toBeGreaterThan(-1);
    expect(emptyIdx).toBeLessThan(failIdx);
  });
});
