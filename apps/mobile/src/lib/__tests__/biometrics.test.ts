/**
 * Biometrics — the signing prompt must actually appear.
 *
 * Regression test for 2026-11-29: the signing modal never showed a
 * fingerprint prompt, because the prompt was a side effect of a
 * biometric-gated keychain read that resolves null silently when
 * nothing is stored yet. The rebuild shows an explicit
 * `authenticateAsync` prompt first (lib/biometrics.ts) and only then
 * reads the stored password with a plain, prompt-free read.
 * Mocked native auth throughout — no real scanner involved.
 */
import * as fs from 'fs';
import * as path from 'path';
import { authenticateBiometrics, isBiometricsAvailable } from '../biometrics';

jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(),
  isEnrolledAsync: jest.fn(),
  authenticateAsync: jest.fn(),
}));

import * as LocalAuthentication from 'expo-local-authentication';

const mocked = LocalAuthentication as unknown as {
  hasHardwareAsync: jest.Mock<Promise<boolean>, []>;
  isEnrolledAsync: jest.Mock<Promise<boolean>, []>;
  authenticateAsync: jest.Mock<Promise<{ success: boolean; error?: string }>, [object?]>;
};

const SRC = path.resolve(__dirname, '..', '..');

function read(rel: string): string {
  return fs.readFileSync(path.join(SRC, rel), 'utf8');
}

function setAvailable(hardware = true, enrolled = true) {
  mocked.hasHardwareAsync.mockResolvedValue(hardware);
  mocked.isEnrolledAsync.mockResolvedValue(enrolled);
}

beforeEach(() => {
  jest.resetAllMocks();
});

describe('isBiometricsAvailable', () => {
  it('is true only with hardware and something enrolled', async () => {
    setAvailable(true, true);
    await expect(isBiometricsAvailable()).resolves.toBe(true);
  });

  it('is false when nothing is enrolled', async () => {
    setAvailable(true, false);
    await expect(isBiometricsAvailable()).resolves.toBe(false);
  });

  it('is false when there is no scanner hardware', async () => {
    setAvailable(false, false);
    await expect(isBiometricsAvailable()).resolves.toBe(false);
  });

  it('is false, never a throw, when the check itself fails', async () => {
    mocked.hasHardwareAsync.mockRejectedValue(new Error('native boom'));
    mocked.isEnrolledAsync.mockResolvedValue(true);
    await expect(isBiometricsAvailable()).resolves.toBe(false);
  });
});

describe('authenticateBiometrics — the signing prompt', () => {
  it('invokes the fingerprint prompt on a signing flow with biometrics enabled, and returns true on success', async () => {
    setAvailable(true, true);
    mocked.authenticateAsync.mockResolvedValue({ success: true });
    await expect(authenticateBiometrics('Authenticate to sign this transaction')).resolves.toBe(true);
    expect(mocked.authenticateAsync).toHaveBeenCalledTimes(1);
    expect(mocked.authenticateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ promptMessage: 'Authenticate to sign this transaction' }),
    );
  });

  it('returns false, never throws, when the user cancels the prompt', async () => {
    setAvailable(true, true);
    mocked.authenticateAsync.mockResolvedValue({ success: false, error: 'user_cancel' });
    await expect(authenticateBiometrics('Authenticate to sign this transaction')).resolves.toBe(false);
  });

  it('returns false, never throws, when the device locks the user out', async () => {
    setAvailable(true, true);
    mocked.authenticateAsync.mockResolvedValue({ success: false, error: 'lockout' });
    await expect(authenticateBiometrics('Authenticate to sign this transaction')).resolves.toBe(false);
  });

  it('returns false, never throws, when the native call rejects', async () => {
    setAvailable(true, true);
    mocked.authenticateAsync.mockRejectedValue(new Error('User canceled the authentication'));
    await expect(authenticateBiometrics('Authenticate to sign this transaction')).resolves.toBe(false);
  });

  it('never shows a prompt when nothing is enrolled', async () => {
    setAvailable(true, false);
    await expect(authenticateBiometrics('Authenticate to sign this transaction')).resolves.toBe(false);
    expect(mocked.authenticateAsync).not.toHaveBeenCalled();
  });

  it('never leaks the native error string to the caller — the result is a plain boolean', async () => {
    setAvailable(true, true);
    mocked.authenticateAsync.mockResolvedValue({ success: false, error: 'authentication_failed' });
    const result = await authenticateBiometrics('Authenticate to sign this transaction');
    expect(result).toBe(false);
    expect(typeof result).toBe('boolean');
  });
});

describe('signing flow wiring (source guarantees)', () => {
  it('the auth modal shows the explicit prompt before reading the stored password', () => {
    const src = read('components/AuthModal.tsx');
    expect(src).toContain("await authenticateBiometrics('Authenticate to sign this transaction')");
    expect(src).toContain('await readBiometricSessionPassword()');
    // The modal never touches the native module directly — one prompt
    // path, through lib/biometrics.
    expect(src).not.toContain('expo-local-authentication');
    expect(src).not.toContain('LocalAuthentication.authenticateAsync');
  });

  it('a cancelled or failed scan shows one plain message and falls back to the password field', () => {
    const src = read('components/AuthModal.tsx');
    expect(src).toContain("Authentication didn't work. Try again.");
    expect(src).toContain('setFormVisible(true)');
    expect(src).not.toContain('user_cancel');
    expect(src).not.toContain('authentication_failed');
  });

  it('the stored-password read and save carry no second prompt', () => {
    const src = read('lib/wallet.ts');
    expect(src).not.toContain('requireAuthentication');
    expect(src).not.toContain('Authenticate to enable biometric signing');
    expect(src).not.toContain('Authenticate to sign this transaction');
  });

  it('the Settings toggle runs a real test check before it can turn on', () => {
    const src = read('app/settings.tsx');
    expect(src).toContain('onBiometricsToggle');
    expect(src).toContain("await authenticateBiometrics('Authenticate to turn on biometric signing')");
    expect(src).toContain('updateSettings({ biometrics: true })');
    // The old instant flip, with no check at all, is gone.
    expect(src).not.toContain('updateSettings({ biometrics: v })');
  });
});

describe('a successful scan is terminal — no password after the fingerprint', () => {
  it('after a passed scan the password field is never shown for that attempt', () => {
    const src = read('components/AuthModal.tsx');
    const afterRead = src.slice(src.indexOf('await readBiometricSessionPassword()'));
    // Completes through the stored password when one exists.
    expect(afterRead).toContain('onAuthenticated(stored, true)');
    // With nothing stored, the attempt ends with a plain message —
    // the password form is never armed after a successful scan.
    expect(afterRead).toContain('setBioSetupNeeded(true)');
    expect(afterRead).not.toContain('setFormVisible(true)');
  });

  it('the setup-needed state explains the one-time setup in plain language and offers only Close', () => {
    const src = read('components/AuthModal.tsx');
    expect(src).toContain('bioSetupNeeded');
    expect(src).toContain('fingerprint signing isn’t set up yet');
    expect(src).toContain('Unlock with your password once to set it up.');
    expect(src).toContain('label="Close"');
  });

  it('a failed or cancelled scan still falls back to the password field', () => {
    const src = read('components/AuthModal.tsx');
    // Only a FAILED scan arms the form — the !ok branch.
    expect(src).toContain('if (!ok) {');
    expect(src).toContain('setBioFailed(true)');
    expect(src).toContain("Authentication didn't work. Try again.");
  });
});
