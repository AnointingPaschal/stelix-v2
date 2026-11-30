/**
 * Circle wallet unification — the Circle wallet as a first-class
 * active wallet (2026-11-30).
 *
 * The user asked why the Circle wallet looked like a long settings
 * page instead of a wallet. Now it renders exactly like the normal
 * custodial Home (same AppHeader, navy portfolio card, 5-action
 * card, My Assets, bottom menu) but scoped to Circle products only:
 * USDC / EURC / cirBTC on Arc, Send, Receive, Gateway, Bridge.
 * No chain switch while it is active (strictly Arc); switching back
 * to a custodial wallet restores the normal Home WITH the chain
 * switcher. Source checks, following the appshell.test.ts pattern.
 */
import * as fs from 'fs';
import * as path from 'path';
import { parseActiveWalletKind, isCircleWalletKind, ACTIVE_WALLET_KIND_KEY } from '../activeWalletKind';

const MOBILE = path.resolve(__dirname, '..', '..', '..');

function src(rel: string): string {
  return fs.readFileSync(path.join(MOBILE, rel), 'utf8');
}

const HOME = 'src/app/(tabs)/index.tsx';
const CIRCLE_HOME = 'src/components/CircleHome.tsx';
const GATEWAY_CARD = 'src/components/GatewaySendCard.tsx';
const CUSTODIAL_ONLY = 'src/components/CustodialOnly.tsx';
const CIRCLE_SCREEN = 'src/app/circle.tsx';
const TOKEN_DETAIL = 'src/app/token/[symbol].tsx';

/** Custodial-only screens: the Circle wallet must never open them. */
const CUSTODIAL_SCREENS = [
  'src/app/send.tsx',
  'src/app/(tabs)/swap.tsx',
  'src/app/(tabs)/vault.tsx',
  'src/app/discipline.tsx',
  'src/app/import-token.tsx',
  'src/app/add-liquidity.tsx',
];

describe('activeWalletKind helpers', () => {
  it('parses only the exact "circle" value as circle', () => {
    expect(parseActiveWalletKind('circle')).toBe('circle');
    expect(parseActiveWalletKind('custodial')).toBe('custodial');
  });

  it('falls back to custodial for anything unknown, so a corrupt value can never strand the user', () => {
    expect(parseActiveWalletKind(null)).toBe('custodial');
    expect(parseActiveWalletKind(undefined)).toBe('custodial');
    expect(parseActiveWalletKind('')).toBe('custodial');
    expect(parseActiveWalletKind('CIRCLE')).toBe('custodial');
    expect(parseActiveWalletKind('arc')).toBe('custodial');
  });

  it('isCircleWalletKind is true only for circle', () => {
    expect(isCircleWalletKind('circle')).toBe(true);
    expect(isCircleWalletKind('custodial')).toBe(false);
    expect(isCircleWalletKind(null)).toBe(false);
    expect(isCircleWalletKind(undefined)).toBe(false);
  });

  it('the persisted key is versioned, so a future format change cannot collide with the old value', () => {
    expect(ACTIVE_WALLET_KIND_KEY).toBe('stelix.activeWalletKind.v1');
  });
});

describe('Home adapts per active wallet', () => {
  it('Home renders CircleHome when the Circle wallet is active, and the custodial Home otherwise', () => {
    const text = src(HOME);
    expect(text).toContain("import CircleHome from '../../components/CircleHome'");
    expect(text).toMatch(/const isCircle = isCircleWalletKind\(activeWalletKind\) && circle\?\.activeWallet != null/);
    expect(text).toMatch(/if \(isCircle\) return <CircleHome \/>;/);
  });

  it('AppContext carries the kind in state, persists it, and exposes the setter', () => {
    const text = src('src/store/AppContext.tsx');
    expect(text).toContain('activeWalletKind: ActiveWalletKind');
    expect(text).toContain('ACTIVE_WALLET_KIND_KEY');
    expect(text).toContain('setActiveWalletKind');
    expect(text).toContain("useState<ActiveWalletKind>('custodial')");
  });

  it('switching to a custodial wallet always sets the kind back to custodial', () => {
    const text = src('src/store/AppContext.tsx');
    expect(text).toMatch(/switchWallet[\s\S]{0,600}setActiveWalletKind\('custodial'\)/);
  });
});

describe('CircleHome: the normal wallet, Circle products only', () => {
  it('renders the same shell as the custodial Home: AppHeader, portfolio card, My Assets, bottom menu via the tab bar', () => {
    const text = src(CIRCLE_HOME);
    expect(text).toContain('<AppHeader />');
    expect(text).toContain('My Assets');
    expect(text).toContain('portfolio');
  });

  it('has exactly the five Circle quick actions: Send, Receive, Gateway, Bridge, History', () => {
    const text = src(CIRCLE_HOME);
    for (const label of ['Send', 'Receive', 'Gateway', 'Bridge', 'History']) {
      expect(text).toContain(`label="${label}"`);
    }
  });

  it('offers no custodial route: no Swap, no Vault, no Add Liquidity, no import, no wallet-setup', () => {
    const text = src(CIRCLE_HOME);
    expect(text).not.toContain("'/swap'");
    expect(text).not.toContain("'/vault'");
    expect(text).not.toContain('label="Swap"');
    expect(text).not.toContain('label="Discipline"');
    expect(text).not.toContain("'/import'");
    expect(text).not.toContain("'/wallet-setup'");
    expect(text).not.toContain('label="Add Liquidity"');
    expect(text).not.toContain("'/add-liquidity'");
  });

  it('has no chain switch: no NetworkSheet, no setChain, no chain picker', () => {
    const text = src(CIRCLE_HOME);
    expect(text).not.toContain('NetworkSheet');
    expect(text).not.toContain('setChain');
    expect(text).not.toContain('ChainPicker');
    expect(text).toContain("getChain('arc-mainnet')");
  });

  it('Send opens the Circle send sheet and surfaces the real result, Receive goes to the Circle address', () => {
    const text = src(CIRCLE_HOME);
    expect(text).toContain('setSendOpen(true)');
    expect(text).toContain('circle.sendUsdc');
    expect(text).toContain("router.push('/receive')");
  });

  it('Gateway and Bridge go to the manage screen sections, History goes to the History tab', () => {
    const text = src(CIRCLE_HOME);
    expect(text).toContain("params: { section: 'gateway' }");
    expect(text).toContain("params: { section: 'anywhere' }");
    expect(text).toContain("router.push('/(tabs)/history')");
  });

  it('the new files never mention the admin, sync or infrastructure to the user', () => {
    for (const file of [CIRCLE_HOME, GATEWAY_CARD, CUSTODIAL_ONLY, 'src/lib/activeWalletKind.ts']) {
      const text = src(file);
      expect(text).not.toMatch(/\badmin\b/i);
      expect(text).not.toMatch(/\bsync\b/i);
      expect(text).not.toMatch(/\bbackend\b/i);
      expect(text).not.toMatch(/\binfrastructure\b/i);
    }
  });
});

describe('CustodialOnly guard', () => {
  it.each(CUSTODIAL_SCREENS)('%s is wrapped so the Circle wallet can never open it', (file) => {
    const text = src(file);
    expect(text).toContain('CustodialOnly');
    expect(text).toContain('<CustodialOnly>');
  });

  it('the guard redirects to Home (the Circle Home when the Circle wallet is active)', () => {
    const text = src(CUSTODIAL_ONLY);
    expect(text).toContain("router.replace('/(tabs)')");
    expect(text).toContain('isCircleWalletKind');
  });
});

describe('/circle is the Circle wallet detail/manage screen', () => {
  it('keeps the honest "cannot do" note and the PIN risk note', () => {
    const text = src(CIRCLE_SCREEN);
    expect(text).toContain('What this wallet cannot do');
    expect(text).toContain('Stelix cannot recover your PIN');
  });

  it('shares the Gateway send card with the Bridge tab and has the bottom menu', () => {
    const text = src(CIRCLE_SCREEN);
    expect(text).toContain('<GatewaySendCard />');
    expect(text).toContain('<BottomNav />');
  });

  it('scrolls to a section when opened with ?section=gateway or ?section=anywhere', () => {
    const text = src(CIRCLE_SCREEN);
    expect(text).toContain('useLocalSearchParams');
    expect(text).toContain("section === 'gateway'");
    expect(text).toContain("section === 'anywhere'");
    expect(text).toContain('scrollTo');
  });
});

describe('tab screens follow the active wallet', () => {
  it('Bridge shows the Gateway send card when the Circle wallet is active', () => {
    const text = src('src/app/(tabs)/bridge.tsx');
    expect(text).toContain('GatewaySendCard');
    expect(text).toContain('showAddFunds');
    expect(text).toContain("params: { section: 'gateway' }");
  });

  it('History fetches the Circle wallet Arc history when the Circle wallet is active', () => {
    const text = src('src/app/(tabs)/history.tsx');
    expect(text).toContain("fetchHistory('arc-mainnet'");
    expect(text).toContain('loadCircleHistory');
    expect(text).toContain('circleAddress');
  });

  it('Receive shows the Circle wallet Arc address when the Circle wallet is active', () => {
    const text = src('src/app/receive.tsx');
    expect(text).toContain("getChain('arc-mainnet')");
    expect(text).toContain('displayChain');
    expect(text).toContain('displayAddress');
  });

  it('token detail hides the custodial numbers and actions while the Circle wallet is active', () => {
    const text = src(TOKEN_DETAIL);
    expect(text).toContain('isCircleWallet');
    expect(text).toContain("sym !== 'USDC' && !isCircleWallet");
    expect(text).toContain('isPoolToken && !isCircleWallet');
    expect(text).toContain('showLockEntry');
  });

  it('creating or importing a wallet makes the new custodial wallet the active one', () => {
    expect(src('src/app/create.tsx')).toContain("setActiveWalletKind('custodial')");
    expect(src('src/app/import.tsx')).toContain("setActiveWalletKind('custodial')");
  });
});

describe('Circle wallet loading never flashes the custodial wallet', () => {
  it('Home holds a blank while the kind is circle and the wallet list has not loaded yet', () => {
    const text = src(HOME);
    expect(text).toContain('circleWalletsLoading');
    expect(text).toContain('!circle.walletsLoaded');
    expect(text).toMatch(/if \(circleWalletsLoading\) return <View style=\{styles\.root\} \/>;/);
  });

  it('the provider exposes walletsLoaded and loads the persisted wallets before the network probe', () => {
    const text = src('src/store/CircleWalletContext.tsx');
    expect(text).toContain('walletsLoaded: boolean');
    expect(text).toContain('setWalletsLoaded(true)');
    expect(text).toMatch(
      /const persisted = await loadPersistedWallets\(\);[\s\S]{0,120}setWalletsLoaded\(true\);[\s\S]{0,120}await refreshStatus\(\);/,
    );
  });

  it("a circle kind whose list loads with no wallet still falls back to the custodial Home", () => {
    const text = src(HOME);
    // The blank is only while loading; the Circle branch still
    // requires a wallet, so no-wallet falls through below.
    expect(text).toMatch(/const isCircle = isCircleWalletKind\(activeWalletKind\) && circle\?\.activeWallet != null/);
    expect(text).toMatch(/if \(isCircle\) return <CircleHome \/>;/);
  });
});
