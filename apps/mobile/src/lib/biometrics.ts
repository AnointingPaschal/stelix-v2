/**
 * Biometrics — the ONE place the fingerprint / face prompt is shown.
 *
 * ROOT CAUSE of the missing prompt (2026-11-29): the signing modal never
 * asked the OS for a biometric check. It read a session-password copy out
 * of the OS keychain with `requireAuthentication` and assumed that read
 * WAS the scanner. That read only prompts when an entry already exists
 * under the key — with nothing stored yet it resolves `null` immediately
 * and silently, so the user never saw a scanner at all. And the entry
 * only ever came into existence from a silent, fire-and-forget save that
 * itself opened a prompt on the success screen AFTER the money was sent,
 * wrapped in a 10-second timeout — a human routinely takes longer than
 * 10 seconds to find the sensor, so the save usually died unnoticed and
 * no entry was ever stored. The same 10-second timeout wrapped the
 * signing-time read, so even a stored entry could be killed mid-prompt.
 *
 * The rebuild, so the prompt is unconditional:
 *   1. Signing (and the Settings toggle) call `authenticateBiometrics()`
 *      FIRST — an explicit `expo-local-authentication` `authenticateAsync`
 *      call, after `hasHardwareAsync` + `isEnrolledAsync` checks. It does
 *      not depend on anything being stored, so it shows every time.
 *   2. Only after that check passes does the modal read the stored
 *      session password — a PLAIN keychain read with no auth gate, so
 *      there is exactly ONE prompt, never two back-to-back.
 *   3. A typed-password sign saves the password silently (no prompt —
 *      the user just passed the fingerprint check, or biometrics are
 *      off). The stored value is still only the session password, never
 *      the seed or private key, and it is still encrypted at rest by the
 *      OS keychain; the biometric gate is the explicit check in step 1.
 *   4. No timeout wraps the prompt: it waits on the person, and the OS
 *      owns its own lockout / timeout. A failed or cancelled check never
 *      throws and never leaks the native error string — callers show one
 *      plain message and fall back to the password.
 */
import * as LocalAuthentication from 'expo-local-authentication';

/** True when this device has a fingerprint / face scanner with something
 *  enrolled. Never throws — an unknown device reads as unavailable. */
export async function isBiometricsAvailable(): Promise<boolean> {
  try {
    const [hardware, enrolled] = await Promise.all([
      LocalAuthentication.hasHardwareAsync(),
      LocalAuthentication.isEnrolledAsync(),
    ]);
    return hardware && enrolled;
  } catch {
    return false;
  }
}

/**
 * Show the OS fingerprint / face prompt and report whether the user
 * passed it. Returns false (never throws) when biometrics are not set
 * up, the user cancels, the check fails, or the device locks the user
 * out — the caller shows a plain message and falls back to the password.
 * The native error string is never returned or shown to the user.
 */
export async function authenticateBiometrics(promptMessage: string): Promise<boolean> {
  try {
    if (!(await isBiometricsAvailable())) return false;
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage,
      cancelLabel: 'Use password',
    });
    return result.success;
  } catch {
    return false;
  }
}
