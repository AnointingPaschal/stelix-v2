/**
 * Signing modal — no inline session-password field may remain on any
 * on-chain screen, and every on-chain screen must sign through the one
 * shared SignTransactionModal. Pure helpers + source checks, following
 * the no-placeholder test pattern (fs reads, no RN imports).
 */
import * as fs from 'fs';
import * as path from 'path';
import { classifySignError, isWrongPasswordError, shortAddr, validateSignPassword } from '../signing';

const SRC = path.resolve(__dirname, '..', '..');
const APP = path.join(SRC, 'app');

function read(rel: string): string {
  return fs.readFileSync(path.join(SRC, rel), 'utf8');
}

/** On-chain screens: the only places a transaction could previously be
 *  signed from an inline password field. */
const ONCHAIN_SCREENS = [
  'app/send.tsx',
  'app/(tabs)/swap.tsx',
  'app/token/[symbol].tsx',
  'app/vault/[id].tsx',
];

describe('validateSignPassword', () => {
  it('rejects empty and short passwords before the wallet is touched', () => {
    expect(validateSignPassword('')).toMatch(/at least 8/);
    expect(validateSignPassword('short')).toMatch(/at least 8/);
  });

  it('accepts an 8+ character password for the decrypt attempt', () => {
    expect(validateSignPassword('Test1234')).toBeNull();
  });
});

describe('isWrongPasswordError', () => {
  it('recognises the decrypt failure the wallet throws on a wrong password', () => {
    expect(isWrongPasswordError(new Error('Wrong password — wallet could not be unlocked.'))).toBe(true);
  });

  it('does not treat chain / network errors as wrong passwords', () => {
    expect(isWrongPasswordError(new Error('Swap execution is unavailable'))).toBe(false);
    expect(isWrongPasswordError(new Error('insufficient funds'))).toBe(false);
  });
});

describe('shortAddr', () => {
  it('shortens 0x addresses and leaves labels whole', () => {
    expect(shortAddr('0x1234567890abcdef1234567890abcdef12345678')).toBe('0x1234…5678');
    expect(shortAddr('Set when the swap is built')).toBe('Set when the swap is built');
  });
});

describe('no inline session-password field on any on-chain screen', () => {
  it('no on-chain screen contains the old inline label', () => {
    const offenders = ONCHAIN_SCREENS.filter((f) => read(f).includes('Session password (to sign)'));
    expect(offenders).toEqual([]);
  });

  it('no on-chain screen prompts for the session password with Alert.alert', () => {
    const offenders = ONCHAIN_SCREENS.filter((f) => read(f).includes('Session password required'));
    expect(offenders).toEqual([]);
  });

  it('no on-chain screen keeps a page-level password state for signing', () => {
    // The modal owns the only password state now; a screen holding its
    // own `password` useState for signing would be an inline field.
    const offenders = ONCHAIN_SCREENS.filter((f) => /const \[password, setPassword\]/.test(read(f)));
    expect(offenders).toEqual([]);
  });
});

describe('every on-chain screen signs through the shared modal', () => {
  it('all four screens import and render SignTransactionModal', () => {
    for (const f of ONCHAIN_SCREENS) {
      const text = read(f);
      expect(text).toContain('SignTransactionModal');
      expect(text).toContain('<SignTransactionModal');
    }
  });

  it('all four screens hand the modal an onSign callback and an onSigned callback', () => {
    for (const f of ONCHAIN_SCREENS) {
      const text = read(f);
      expect(text).toContain('onSign=');
      expect(text).toContain('onSigned=');
    }
  });

  it('signing still goes through getSignerForChain, only inside the modal callbacks', () => {
    for (const f of ONCHAIN_SCREENS) {
      const text = read(f);
      expect(text).toContain('getSignerForChain(password,');
    }
  });
});

describe('SignTransactionModal guarantees', () => {
  const modal = () => read('components/SignTransactionModal.tsx');
  const auth = () => read('components/AuthModal.tsx');

  it('review phase shows NO auth UI — no password field, label, hint, biometric button or secure note anywhere in the confirm modal', () => {
    const src = modal();
    expect(src).not.toContain('>Authenticate to sign<');
    expect(src).not.toContain('authLabel');
    expect(src).not.toContain('Your password decrypts the wallet on this device');
    expect(src).not.toContain('Sign with biometrics instead');
    expect(src).not.toContain('Closing this sheet cancels — nothing is sent.');
    // The confirm modal holds NO password field at all now — auth lives
    // in its own separate modal (AuthModal). No inline password state,
    // no embedded hint, no red signing error in this file.
    expect(src).not.toContain('<TextInput');
    expect(src).not.toContain('placeholder="Session password"');
    expect(src).not.toContain('authVisible');
    expect(src).not.toContain('Signing failed');
    expect(src).not.toContain('Enter your password once to enable fingerprint signing');
    expect(src).not.toContain('authenticateBiometrics');
    expect(src).not.toContain('readBiometricSessionPassword');
    // Tapping the action button opens the separate auth modal instead.
    expect(src).toContain('<AuthModal');
    expect(src).toContain('setAuthOpen(true)');
  });

  it('the separate auth modal shows the fingerprint prompt explicitly, before the stored-password read', () => {
    const src = auth();
    expect(src).toContain("await authenticateBiometrics('Authenticate to sign this transaction')");
    expect(src).toContain('await readBiometricSessionPassword()');
    expect(src).toContain('onAuthenticated(stored, true)');
    // The auth modal goes through the one biometrics helper — it never
    // touches the native module directly, so there is exactly one
    // prompt path.
    expect(src).not.toContain('expo-local-authentication');
    expect(src).not.toContain('LocalAuthentication.authenticateAsync');
    expect(src).not.toContain('LocalAuthentication.hasHardwareAsync');
    expect(src).not.toContain('LocalAuthentication.isEnrolledAsync');
  });

  it('a failed/cancelled scan falls through to the password field — never a dead-end error; a passed scan never does', () => {
    const src = auth();
    expect(src).not.toContain('Biometrics unavailable or cancelled');
    expect(src).toContain("Authentication didn't work. Try again.");
    expect(src).toContain('setFormVisible(true)');
    // Auth failures are plain and never red.
    expect(src).not.toContain('COLORS.red');
    expect(src).not.toContain('Signing failed');
    // A PASSED scan is terminal: after the stored-password read the
    // password field is never shown for that attempt — a missing
    // stored copy ends the attempt with a plain message instead of
    // asking for the password after the fingerprint (double-auth).
    const afterRead = src.slice(src.indexOf('await readBiometricSessionPassword()'));
    expect(afterRead).toContain('onAuthenticated(stored, true)');
    expect(afterRead).toContain('setBioSetupNeeded(true)');
    expect(afterRead).not.toContain('setFormVisible(true)');
  });

  it('a typed-password sign saves the password for next time', () => {
    expect(modal()).toContain('saveBiometricSessionPassword(passwordValue)');
  });

  it('a wrong-password sign reopens the auth modal with a plain classified error', () => {
    const src = modal();
    expect(src).toContain('classifySignError');
    expect(src).toContain('isWrongPasswordError(e)');
    expect(src).toContain('setAuthError(classifySignError(e))');
    expect(src).toContain('setAuthOpen(true)');
    expect(src).not.toContain('Signing failed — nothing was sent.');
  });

  it('a non-auth sign failure shows inline with a one-tap retry and never reopens the auth modal', () => {
    const src = modal();
    expect(src).toContain('setSignError(classifySignError(e))');
    expect(src).toContain('lastCredentials');
    expect(src).toContain("label=\"Retry\"");
    expect(src).toContain('signWith(creds.password, creds.viaBiometrics)');
  });

  it('a wrong password classifies to a plain retry message, never the raw error', () => {
    expect(classifySignError(new Error('Wrong password — wallet could not be unlocked.'))).toBe(
      'Wrong password — nothing was sent. Try again.',
    );
  });

  it('closing cancels with nothing sent and cannot dismiss mid-send', () => {
    const src = modal();
    expect(src).toContain("if (phase === 'signing') return; // never dismiss mid-send");
    expect(src).toContain('onClose()');
  });

  it('shows success with the tx hash and an explorer link', () => {
    expect(modal()).toContain('Transaction sent');
    expect(modal()).toContain('View on explorer');
  });

  it('never calls the secret-export path and never renders a seed phrase', () => {
    expect(modal()).not.toContain('exportSecret');
    expect(modal()).not.toContain('mnemonic');
    expect(auth()).not.toContain('exportSecret');
    expect(auth()).not.toContain('mnemonic');
  });

  it('the auth modal clears the password from state on submit and on open', () => {
    const occurrences = auth().split("setPassword('')").length - 1;
    expect(occurrences).toBeGreaterThanOrEqual(2);
  });

  it('maintenance gate is unchanged — signing stays blocked with the admin message and a Close button', () => {
    const src = modal();
    expect(src).toContain('Maintenance is on — signing is paused. Nothing can be sent right now.');
    expect(src).toContain('Maintenance is on — signing is paused. Nothing was sent.');
  });

  it('a biometric sign does not re-save the already-stored password (no second biometric prompt)', () => {
    const src = modal();
    expect(src).toContain('signWith(password, viaBiometrics)');
    expect(src).toContain('!viaBiometrics');
  });

  it('a History / balance-refresh failure after the send never masquerades as a failed signing', () => {
    const src = modal();
    expect(src).toContain('await onSigned(res)');
    // onSigned is wrapped: its failure is swallowed, success is shown.
    expect(src).toContain('The tx is sent; History / balances catch up on next refresh.');
  });
});

describe('unlock page is untouched', () => {
  it('src/app/unlock.tsx still exists and still handles the initial unlock', () => {
    expect(fs.existsSync(path.join(APP, 'unlock.tsx'))).toBe(true);
    expect(read('app/unlock.tsx')).toContain('Unlock Wallet');
  });
});
