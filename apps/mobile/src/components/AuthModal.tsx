/**
 * AuthModal — the ONE place a transaction is authenticated, in its own
 * separate modal AFTER the user taps "Sign & Send" in the confirm
 * modal (components/SignTransactionModal.tsx).
 *
 * The password field used to sit inside the confirm modal, next to the
 * transaction summary, with a red failure error underneath it. That mixed deciding (is this the right transaction?) with
 * proving (is this the right person?) and collapsed every failure —
 * wrong password, stale quote, no network, reverted tx — into one red
 * dead end. Now the confirm modal only confirms, and this modal only
 * authenticates:
 *
 *   1. Fingerprint / face first, when biometrics are enabled in
 *      Settings and the device has them enrolled: an explicit
 *      fingerprint / face prompt (lib/biometrics.ts
 *      authenticateBiometrics — it does not depend on anything being
 *      stored, so it shows every time). Only after the user passes it
 *      is the stored password read (a plain keychain read, no second
 *      prompt) and handed to the caller to sign with. A passed scan
 *      is TERMINAL for the attempt: it completes the action through
 *      the stored password and the password field is never shown
 *      after it. When no password is stored yet, the attempt ends
 *      with one plain message instead of asking for the password —
 *      the stored copy is created the next time the user types the
 *      session password to unlock, so the next signing completes on
 *      the fingerprint alone. A cancelled / failed scan shows one
 *      plain message and falls through to the password field —
 *      never a dead-end error, never the raw native error text.
 *   2. Password, when biometrics are off / unavailable / failed, or
 *      after a failed sign attempt (the caller reopens this modal with
 *      a plain error and the password field showing — no second scan).
 *   3. The caller signs with the password this modal returns. A
 *      failed sign reopens this modal with the plain error and a
 *      retry — the confirm modal never shows a signing error.
 *
 * Every message here is plain language, never red, never technical.
 * The password is cleared from state on close and after it is handed
 * over, and is never stored (except the optional keychain copy the
 * caller saves after a successful typed sign — see lib/wallet.ts).
 */
import { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { COLORS } from '../theme';
import { BottomSheet, Btn } from './ui';
import { authenticateBiometrics, isBiometricsAvailable } from '../lib/biometrics';
import { validateSignPassword } from '../lib/signing';
import { readBiometricSessionPassword } from '../lib/wallet';

interface AuthModalProps {
  visible: boolean;
  /** Settings → Biometric Auth toggle. */
  biometricsEnabled: boolean;
  /** e.g. 'Sign & Send Swap' — the confirm modal's action label, so
   *  the button here reads the same as the button that opened it. */
  actionLabel: string;
  /** Plain error from the last sign attempt (wrong password, …),
   *  shown with a retry. When set, the modal opens straight on the
   *  password field — no second fingerprint scan. */
  error?: string | null;
  onCancel: () => void;
  /** The user proved who they are; the caller signs with this
   *  password (or the stored one released by biometrics) and closes
   *  this modal. Never called with a short/empty password. */
  onAuthenticated: (password: string, viaBiometrics: boolean) => void;
}

export function AuthModal({
  visible,
  biometricsEnabled,
  actionLabel,
  error,
  onCancel,
  onAuthenticated,
}: AuthModalProps) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [bioFailed, setBioFailed] = useState(false);
  const [formVisible, setFormVisible] = useState(false);
  /** A scan passed but no stored password exists to release: the
   *  attempt ends with a plain message — the password field is never
   *  shown after a successful scan. */
  const [bioSetupNeeded, setBioSetupNeeded] = useState(false);
  const [localError, setLocalError] = useState('');

  // Fresh state every time the modal opens. A retry after a failed
  // sign opens straight on the password field — prompting the
  // fingerprint again would read the same stored password that just
  // failed and loop.
  useEffect(() => {
    if (!visible) return;
    setPassword('');
    setBusy(false);
    setBioFailed(false);
    setBioSetupNeeded(false);
    setLocalError('');
    if (error) {
      setFormVisible(true);
      return;
    }
    if (!biometricsEnabled) {
      setFormVisible(true);
      return;
    }
    setFormVisible(false);
    let cancelled = false;
    setBusy(true);
    void (async () => {
      const available = await isBiometricsAvailable();
      if (cancelled) return;
      if (!available) {
        setFormVisible(true);
        setBusy(false);
        return;
      }
      // The prompt, every time: the old flow read the keychain copy
      // and hoped the read would prompt — with nothing stored yet it
      // returned null silently and the user never saw a scanner.
      const ok = await authenticateBiometrics('Authenticate to sign this transaction');
      if (cancelled) return;
      if (!ok) {
        setBioFailed(true);
        setFormVisible(true);
        setBusy(false);
        return;
      }
      const stored = await readBiometricSessionPassword();
      if (cancelled) return;
      setBusy(false);
      if (stored) {
        onAuthenticated(stored, true);
        return;
      }
      // The scan passed — the attempt is over. The password field is
      // never shown after a successful scan: asking for the password
      // after the fingerprint is the double-auth the user reported.
      // Nothing is stored yet (the copy is created the next time the
      // session password is typed to unlock), so there is nothing
      // this attempt can sign with; the modal ends here with a plain
      // message instead of a second prompt.
      setBioSetupNeeded(true);
    })();
    return () => {
      cancelled = true;
    };
    // Runs on open only: the caller owns the sign attempt, this modal
    // only collects the proof.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  function submit() {
    if (busy || !formVisible) return;
    const validation = validateSignPassword(password);
    if (validation) {
      setLocalError(validation);
      return;
    }
    setLocalError('');
    setPassword('');
    onAuthenticated(password, false);
  }

  // One plain message, never red, never technical: the caller's error
  // from the last sign attempt wins, then a passed scan with nothing
  // stored yet, then a too-short password, then a failed/cancelled
  // fingerprint check.
  const message =
    error ??
    (bioSetupNeeded
      ? 'Your fingerprint worked, but fingerprint signing isn’t set up yet. Unlock with your password once to set it up.'
      : localError !== ''
        ? localError
        : bioFailed
          ? "Authentication didn't work. Try again."
          : null);

  return (
    <BottomSheet visible={visible} onClose={onCancel} title="Confirm it's you">
      <View>
        {busy && !formVisible ? (
          <Text style={styles.waiting}>Waiting for authentication…</Text>
        ) : null}
        {formVisible ? (
          <>
            {/* Keyboard avoidance lives in BottomSheet (KeyboardAvoidingView
                + sheet shrinks by keyboard height + ScrollView scrolls to
                the end on keyboard show), so this input and the Sign button
                below it stay above the keyboard. */}
            <TextInput
              style={styles.passwordInput}
              secureTextEntry
              placeholder="Session password"
              placeholderTextColor={COLORS.textMuted}
              value={password}
              onChangeText={(v) => {
                setPassword(v);
                if (localError) setLocalError('');
              }}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="go"
              editable={!busy}
              onSubmitEditing={submit}
            />
          </>
        ) : null}
        {message ? <Text style={styles.message}>{message}</Text> : null}

        {bioSetupNeeded ? (
          <View style={styles.actions}>
            <Btn label="Close" variant="primary" onPress={onCancel} style={styles.actionBtn} />
          </View>
        ) : (
          <View style={styles.actions}>
            <Btn label="Cancel" variant="ghost" onPress={onCancel} disabled={busy} style={styles.actionBtn} />
            <Btn
              label={busy ? 'Waiting…' : actionLabel}
              variant="primary"
              onPress={submit}
              disabled={busy || !formVisible}
              loading={busy}
              style={styles.actionBtn}
            />
          </View>
        )}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  actionBtn: { flex: 1 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 16 },
  message: { color: COLORS.text, fontSize: 12, fontWeight: '700', lineHeight: 17, marginTop: 8 },
  passwordInput: {
    borderColor: COLORS.border,
    borderRadius: 12,
    borderWidth: 1,
    fontSize: 14,
    marginTop: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  waiting: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, marginTop: 6 },
});
