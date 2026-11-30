/** Screen 4 — Import Wallet (v1 sheet layout as a full screen):
 *  Seed Phrase / Private Key toggle, Wallet Name, recovery phrase or key,
 *  new session password + confirm, Import & Secure button. Scam warning
 *  kept at the top.
 *
 *  Errors are shown INLINE on the page. Never use Alert.alert here:
 *  on react-native-web Alert.alert is an empty no-op, so a failure used
 *  to look like a silent dead button (2026-11-26 bug). */
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS } from '../theme';
import { Btn, RiskNote, centeredContent } from '../components/ui';
import { hasWallet, importWallet, isValidMnemonic, verifySessionPassword, IMPORT_STEP_LABELS } from '../lib/wallet';
import type { ImportStep } from '../lib/wallet';
import {
  applyBoxText,
  filledWordCount,
  joinSeedPhrase,
  parseSeedPhrase,
} from '../lib/seedPhrase';
import { isStorageDegraded } from '../lib/storage';
import { useApp } from '../store/AppContext';

type Method = 'seed' | 'key';

export default function ImportWallet() {
  const { setOnboarded, setUnlocked, refreshWallets, setActiveWalletKind } = useApp();
  const insets = useSafeAreaInsets();

  const [method, setMethod] = useState<Method>('seed');
  const [name, setName] = useState('');
  // Private-key method only — the seed-phrase method uses one input box
  // per word below (see `words`), never a single textarea.
  const [secret, setSecret] = useState('');
  // One box per word, starting at 12 and growing to 24 when a word lands
  // past box 12 (see lib/seedPhrase). Pasting a whole phrase into any
  // box distributes the words across the boxes automatically.
  const [words, setWords] = useState<string[]>(() => Array(12).fill(''));
  // Which word box is focused, for the mint focus ring.
  const [focusedBox, setFocusedBox] = useState<number | null>(null);
  const boxRefs = useRef<({ focus: () => void } | null)[]>([]);

  function focusBox(index: number, count: number = words.length): void {
    if (index < 0 || index >= count) return;
    // Let the state update land before moving focus.
    setTimeout(() => boxRefs.current[index]?.focus(), 0);
  }

  function handleWordChange(index: number, text: string): void {
    const { words: next, advanceTo } = applyBoxText(words, index, text);
    setWords(next);
    // Pass the NEW box count: the grid may just have grown 12 → 24,
    // and the old `words.length` would wrongly block focusing box 13.
    if (advanceTo !== null) focusBox(advanceTo, next.length);
  }

  function handleWordKeyPress(index: number, key: string): void {
    // Backspace on an empty box moves back to the previous box, so
    // deleting across boxes feels like one phrase, not 24 fields.
    if (key === 'Backspace' && words[index] === '' && index > 0) focusBox(index - 1);
  }
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Current import step, shown under the button while busy so the
  // ~10–30s KDF on a phone reads as progress, not a dead spinner.
  // importWallet also has a 90s overall timeout that rejects with the
  // step name, so busy can never stick forever (2026-11-27 hang fix).
  const [step, setStep] = useState<ImportStep | null>(null);
  const [degraded, setDegraded] = useState(false);
  // Importing ADDS the wallet alongside any already saved — it never
  // replaces one. When wallets already exist, the import uses the
  // CURRENT app password (verified below), not a new one, so every
  // saved wallet keeps decrypting with the one password.
  const [hasExistingWallet, setHasExistingWallet] = useState(false);
  useEffect(() => {
    void hasWallet().then(setHasExistingWallet);
  }, []);

  async function handleImport() {
    // Btn already disables while loading; this guard also stops a
    // second run from any other trigger (double-tap race).
    if (busy) return;
    setError('');
    setDegraded(false);
    // The secret handed to importWallet: the joined per-word boxes for
    // the seed-phrase method, the pasted key for the private-key method.
    const importSecret = method === 'seed' ? joinSeedPhrase(words) : secret;
    if (method === 'seed') {
      // Same validation as the old textarea — the joined phrase must be
      // a valid 12- or 24-word mnemonic.
      if (parseSeedPhrase(importSecret).length < 12 || !isValidMnemonic(importSecret)) {
        setError('Invalid seed phrase — check every word and the order, then try again.');
        return;
      }
    } else if (importSecret.trim().length < 32) {
      setError('Invalid private key — paste the full private key (with or without 0x).');
      return;
    }
    if (password.length < 8) {
      setError('Password too short — use at least 8 characters for your app password.');
      return;
    }
    if (!hasExistingWallet && password !== confirm) {
      setError('Passwords do not match — re-type the same session password in both fields.');
      return;
    }
    setBusy(true);
    setStep('deriving-address');
    try {
      if (hasExistingWallet && !(await verifySessionPassword(password))) {
        setError("That password doesn't unlock your current wallet — check it and try again.");
        return;
      }
      await importWallet(importSecret, password, name, {
        onProgress: (s) => setStep(s),
        // Default 90s overall timeout lives in importWallet; on expiry
        // it throws `Import timed out at <step>` into this catch.
      });
      await refreshWallets();
      // The imported wallet becomes the active one: it is custodial,
      // so the active kind is custodial even if the Circle wallet was
      // active before.
      setActiveWalletKind('custodial');
      setOnboarded(true);
      setUnlocked(true);
      router.replace('/(tabs)');
    } catch (e) {
      setError(`Import failed: ${e instanceof Error ? e.message : 'That seed phrase or private key could not be used. Check it and try again.'}`);
      if (isStorageDegraded()) setDegraded(true);
    } finally {
      setBusy(false);
      setStep(null);
    }
  }

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={insets.top}>
      <ScrollView style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.inner, centeredContent, { paddingTop: 12 + insets.top, paddingBottom: 32 + insets.bottom }]}>
        <Text style={styles.title}>Import Wallet</Text>
        <Text style={styles.sub}>Name your wallet, select your import method, and provide the credentials.</Text>
        <Text style={styles.warn}>
          Only import a phrase you wrote down yourself. Never import a phrase sent to you by “support”, a website, or
          a stranger — it is a scam and your funds will be stolen.
        </Text>
        {hasExistingWallet ? (
          <Text style={styles.warn}>
            Your existing wallets stay saved — this wallet is added alongside them and uses the same app password.
          </Text>
        ) : null}

        <View style={styles.toggle}>
          <Btn label="Seed Phrase" variant={method === 'seed' ? 'primary' : 'ghost'} onPress={() => setMethod('seed')} style={styles.toggleBtn} />
          <Btn label="Private Key" variant={method === 'key' ? 'primary' : 'ghost'} onPress={() => setMethod('key')} style={styles.toggleBtn} />
        </View>

        <Text style={styles.label}>Wallet Name</Text>
        <TextInput
          style={styles.input}
          placeholder="Wallet Name (e.g. Vault)"
          value={name}
          onChangeText={setName}
        />
        <Text style={styles.label}>{method === 'seed' ? 'Recovery Phrase' : 'Private Key'}</Text>
        {method === 'seed' ? (
          <>
            <Text style={styles.wordCount}>
              {filledWordCount(words)} of {words.length} words — type or paste your phrase, one word per box.
            </Text>
            <View style={styles.wordGrid}>
              {words.map((word, i) => (
                <View key={i} style={[styles.wordCell, focusedBox === i && styles.wordCellFocused]}>
                  <Text style={styles.wordNum}>{i + 1}</Text>
                  <TextInput
                    ref={(r) => {
                      boxRefs.current[i] = r;
                    }}
                    style={styles.wordInput}
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="off"
                    returnKeyType={i === words.length - 1 ? 'done' : 'next'}
                    blurOnSubmit={false}
                    placeholder="word"
                    placeholderTextColor={COLORS.textMuted}
                    value={word}
                    onChangeText={(text) => handleWordChange(i, text)}
                    onKeyPress={({ nativeEvent }) => handleWordKeyPress(i, nativeEvent.key)}
                    onFocus={() => setFocusedBox(i)}
                    onBlur={() => setFocusedBox((v) => (v === i ? null : v))}
                    onSubmitEditing={() => {
                      if (i < words.length - 1) focusBox(i + 1);
                    }}
                  />
                </View>
              ))}
            </View>
          </>
        ) : (
          <TextInput
            style={[styles.input, styles.multiline]}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="Enter your private key (0x…)…"
            value={secret}
            onChangeText={setSecret}
          />
        )}
        <Text style={styles.label}>{hasExistingWallet ? 'Your current app password' : 'Set a new session password'}</Text>
        <TextInput
          style={styles.input}
          secureTextEntry
          placeholder={hasExistingWallet ? 'Enter your current app password' : 'At least 8 characters'}
          value={password}
          onChangeText={setPassword}
        />
        {hasExistingWallet ? null : (
          <>
            <Text style={styles.label}>Confirm password</Text>
            <TextInput
              style={styles.input}
              secureTextEntry
              placeholder="Re-type your password"
              value={confirm}
              onChangeText={setConfirm}
            />
          </>
        )}
        <View style={styles.spacer} />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {degraded ? (
          <Text style={styles.warn}>
            Storage was slow on this device, so the wallet was saved to the app&apos;s fallback store instead of the
            system keychain. Your wallet still works — if this keeps happening, restart the app and try again.
          </Text>
        ) : null}
        <Btn label="Import & Secure" onPress={handleImport} loading={busy} />
        {busy && step ? <Text style={styles.step}>{IMPORT_STEP_LABELS[step]}</Text> : null}
        <RiskNote />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  error: {
    backgroundColor: COLORS.redSoft,
    borderRadius: 12,
    color: COLORS.red,
    fontSize: 12,
    lineHeight: 17,
    marginBottom: 12,
    padding: 10,
  },
  inner: { padding: 16 },
  input: {
    backgroundColor: COLORS.bgMuted,
    borderRadius: 12,
    fontSize: 14,
    marginTop: 6,
    padding: 12,
  },
  label: { color: COLORS.text, fontSize: 12, fontWeight: '700', marginTop: 14 },
  multiline: { minHeight: 96, textAlignVertical: 'top' },
  root: { backgroundColor: COLORS.bg, flex: 1 },
  spacer: { height: 14 },
  step: { color: COLORS.textMuted, fontSize: 12, marginTop: 10, textAlign: 'center' },
  sub: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, marginTop: 4 },
  title: { color: COLORS.text, fontSize: 18, fontWeight: '800' },
  toggle: { backgroundColor: COLORS.bgMuted, borderRadius: 12, flexDirection: 'row', gap: 6, marginTop: 14, padding: 4 },
  toggleBtn: { flex: 1, minHeight: 36 },
  warn: {
    backgroundColor: COLORS.amberSoft,
    borderRadius: 12,
    color: '#92400E',
    fontSize: 12,
    lineHeight: 17,
    marginTop: 12,
    padding: 10,
  },
  wordCell: {
    alignItems: 'center',
    backgroundColor: COLORS.bgMuted,
    borderColor: COLORS.border,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 10,
    width: '31.5%',
  },
  wordCellFocused: { borderColor: COLORS.mint, borderWidth: 1.5 },
  wordCount: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, marginTop: 6 },
  wordGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  wordInput: { flex: 1, fontSize: 13, paddingVertical: 8 },
  wordNum: { color: COLORS.textMuted, fontSize: 11, fontWeight: '700', width: 16 },
});
