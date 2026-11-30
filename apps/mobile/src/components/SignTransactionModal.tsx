/**
 * SignTransactionModal — the ONE place any on-chain activity is
 * confirmed and signed.
 *
 * Used by Send, Swap, Create Lock, Claim Matured, Claim Triggered Stage,
 * Request Break, Execute Break, Bridge and Add Liquidity. No screen in
 * the wallet has an inline "Session password (to sign)" field any more:
 * the user fills the action on the page, taps Review/Confirm, and this
 * bottom sheet opens.
 *
 * Flow:
 *   1. Review — confirmation ONLY: action, from address, network, and
 *      the essential rows (what you pay / receive, value, network
 *      fee). The rest lives behind a "Details" expander, collapsed by
 *      default. No auth UI here — just Cancel and the action button
 *      (e.g. "Sign & Send"). No contract address is ever shown: the
 *      "To" line only appears for a real recipient (a Send); swaps,
 *      locks, claims, breaks, bridges and liquidity all hide it.
 *   2. Auth, on tapping the action button — a SEPARATE modal
 *      (components/AuthModal.tsx) opens: fingerprint / face first
 *      when biometrics are enabled, otherwise the password field. The
 *      confirm modal holds no password field; a non-auth signing error
 *      is shown inline with a one-tap retry (see step 3).
 *   3. Sign & Send — the transaction is signed and sent; the modal
 *      shows sending, then success with the tx hash + explorer link.
 *      A failed sign shows one plain, non-red message — a wrong
 *      password reopens the auth modal, any other failure (network,
 *      gas, revert) shows inline with a one-tap retry that reuses
 *      the credentials already proved for this attempt, so the user
 *      is never asked to authenticate twice for one action. Never
 *      the raw error, never a red failure banner. Recording the tx
 *      in History / refreshing balances after the send is
 *      best-effort: the money already moved, so a failure there can
 *      never masquerade as a failed signing. Closing the modal
 *      cancels — nothing is sent.
 *
 * The modal never shows the seed phrase or private key, and the password
 * is never stored (except the optional keychain copy, see lib/wallet.ts),
 * logged, or left in a page field — it is cleared from state on close
 * and on success.
 */
import { useEffect, useRef, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { AlertTriangle, CheckCircle2, ChevronDown, ExternalLink } from 'lucide-react-native';
import { COLORS } from '../theme';
import { BottomSheet, Btn } from './ui';
import { AuthModal } from './AuthModal';
import { classifySignError, isWrongPasswordError, shortAddr, validateSignPassword } from '../lib/signing';
import { saveBiometricSessionPassword } from '../lib/wallet';
import { useAppOptional } from '../store/AppContext';

export interface SignTxRow {
  label: string;
  value: string;
  danger?: boolean;
}

export interface SignTxRequest {
  /** e.g. 'Confirm Swap', 'Confirm Send', 'Confirm Lock'. */
  title: string;
  /** e.g. 'Sign & Send Swap'. */
  actionLabel: string;
  fromAddress: string;
  /**
   * Recipient address — ONLY for a real recipient (a Send). Omitted
   * for swaps, locks, claims, breaks, bridges and liquidity, whose
   * "to" is a contract the user must never be shown.
   */
  toAddress?: string;
  /** What the To address is, e.g. 'Recipient'. */
  toLabel?: string;
  /** e.g. 'BNB Chain'. */
  network: string;
  /** Essential rows, always visible: what you pay / receive, value,
   *  network fee. Everything else goes in `details`. */
  rows: SignTxRow[];
  /** The rest, behind a "Details" expander (collapsed by default):
   *  rate, minimum received, price impact, slippage, route, … */
  details?: SignTxRow[];
  warning?: string | null;
  /** Explorer base, e.g. 'https://bscscan.com' — tx link is base + /tx/<hash>. */
  explorerBase: string;
}

export interface SignTxResult {
  hash: string;
  blockNumber?: number | null;
  /** Lock id for Create Lock, so the caller can record the on-chain lock. */
  lockId?: number | null;
}

interface SignTransactionModalProps {
  visible: boolean;
  request: SignTxRequest | null;
  /** Settings → Biometric Auth toggle. */
  biometricsEnabled: boolean;
  onClose: () => void;
  /** Sign + send with the password the user proved in the auth modal.
   *  Must throw on a wrong password / failed send. */
  onSign: (password: string) => Promise<SignTxResult>;
  /** Called after a successful send so the caller can record the tx in
   *  History / update locks / refresh balances before success is shown.
   *  Best-effort: a failure here never turns a sent tx into a
   *  "signing failed" (see signWith). */
  onSigned: (result: SignTxResult) => void | Promise<void>;
  /** Maintenance override (tests / callers outside the provider). When
   *  omitted, the modal reads maintenance from AppContext. */
  signingBlocked?: boolean;
  maintenanceMessage?: string;
}

type Phase = 'review' | 'signing' | 'success';

export function SignTransactionModal({
  visible,
  request,
  biometricsEnabled,
  onClose,
  onSign,
  onSigned,
  signingBlocked: signingBlockedProp,
  maintenanceMessage: maintenanceMessageProp,
}: SignTransactionModalProps) {
  const [phase, setPhase] = useState<Phase>('review');
  const [result, setResult] = useState<SignTxResult | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  // Auth lives in its own modal (AuthModal). This modal holds no
  // password field; a non-auth signing failure is shown inline with a
  // one-tap retry, and only a wrong password reopens the auth modal.
  const [authOpen, setAuthOpen] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  // Inline signing error (non-auth failures only) + the credentials
  // proved for this attempt, kept in a ref for this modal session
  // only and never persisted, so a retry needs no second auth.
  const [signError, setSignError] = useState<string | null>(null);
  const lastCredentials = useRef<{ password: string; viaBiometrics: boolean } | null>(null);

  // Maintenance Mode: the ONE signing gate in the wallet. While the admin
  // has maintenance on, no transaction may be signed — the Sign button
  // is replaced by the admin's message. Props win when given (tests);
  // otherwise the live value from AppContext.
  const appCtx = useAppOptional();
  const signingBlocked = signingBlockedProp ?? appCtx?.signingBlocked ?? false;
  const maintenanceMessage = maintenanceMessageProp ?? appCtx?.maintenance.message ?? '';

  // Tell AppContext a transaction flow is open while this modal is
  // visible, so an admin network-mode flip is deferred until the flow
  // finishes or is cancelled — never mid-transaction.
  const setTxActive = appCtx?.setTransactionActive;
  useEffect(() => {
    setTxActive?.(visible);
    return () => {
      setTxActive?.(false);
    };
  }, [visible, setTxActive]);

  // Fresh state every time the modal opens; password never lingers.
  useEffect(() => {
    if (visible) {
      setPhase('review');
      setResult(null);
      setDetailsOpen(false);
      setAuthOpen(false);
      setAuthError(null);
      setSignError(null);
      lastCredentials.current = null;
    }
  }, [visible]);

  function close() {
    if (phase === 'signing') return; // never dismiss mid-send
    setAuthOpen(false);
    setAuthError(null);
    setSignError(null);
    lastCredentials.current = null;
    onClose();
  }

  async function signWith(passwordValue: string, viaBiometrics = false) {
    if (!request) return;
    // Defence in depth: even if a caller opened the modal while
    // maintenance was off and it switched on mid-review, signing refuses.
    if (signingBlocked) {
      setAuthError('Maintenance is on — signing is paused. Nothing was sent.');
      setAuthOpen(true);
      return;
    }
    const validation = validateSignPassword(passwordValue);
    if (validation) {
      setAuthError(validation);
      setAuthOpen(true);
      return;
    }
    // Keep the proved credentials for this modal session only so a
    // non-auth failure can retry without a second authentication.
    lastCredentials.current = { password: passwordValue, viaBiometrics };
    setSignError(null);
    setAuthOpen(false);
    setAuthError(null);
    setPhase('signing');
    try {
      const res = await onSign(passwordValue);
      // Best-effort on purpose: the transaction was already broadcast
      // and mined by now. A History write or balance refresh that
      // throws here used to surface as a signing failure even though
      // the money had moved. It must never do that again — the success
      // screen is shown either way.
      try {
        await onSigned(res);
      } catch {
        // The tx is sent; History / balances catch up on next refresh.
      }
      // A typed-password sign stores the password silently, so the next
      // signing can use the fingerprint scanner. A biometric sign skips
      // this — the password is already stored. Silent on purpose: the
      // user just passed the fingerprint check (or biometrics are off),
      // so prompting again here would be a second scan after the money
      // already moved.
      if (biometricsEnabled && !viaBiometrics) void saveBiometricSessionPassword(passwordValue);
      setResult(res);
      setPhase('success');
    } catch (e) {
      setPhase('review');
      // classifySignError never returns a raw error string or a
      // contract address.
      if (isWrongPasswordError(e)) {
        // Only a wrong password reopens the auth modal — the user
        // must re-prove the password.
        setAuthError(classifySignError(e));
        setAuthOpen(true);
      } else {
        // Any other failure (network, gas, revert) is shown inline
        // with a one-tap retry using the credentials already proved
        // for this attempt — no second authentication.
        setSignError(classifySignError(e));
      }
    }
  }

  /**
   * The action button's one job: open the separate auth modal. The
   * fingerprint prompt / password field live there, not here.
   */
  function handleActionPress() {
    if (!request || phase === 'signing') return;
    setAuthError(null);
    setAuthOpen(true);
  }

  const details = request?.details ?? [];

  return (
    <>
      <BottomSheet visible={visible} onClose={close} title={request?.title ?? 'Confirm Transaction'}>
        {/* No inner ScrollView: BottomSheet scrolls tall content itself, so
            the buttons stay reachable on small phones. */}
        <View>
          {!request ? null : phase === 'success' && result ? (
            <View style={styles.successWrap}>
              <CheckCircle2 size={40} color={COLORS.mintDark} />
              <Text style={styles.successTitle}>Transaction sent</Text>
              <Text style={styles.successSub}>Recorded in History.</Text>
              <Pressable
                style={styles.explorerBtn}
                onPress={() => void Linking.openURL(`${request.explorerBase}/tx/${result.hash}`)}
              >
                <ExternalLink size={14} color={COLORS.navy} />
                <Text style={styles.explorerText}>View on explorer</Text>
              </Pressable>
              <Btn label="Done" onPress={close} style={styles.doneBtn} />
            </View>
          ) : (
            <>
              <View style={styles.addrCard}>
                <AddrRow label="From" value={shortAddr(request.fromAddress, 8)} />
                {request.toAddress ? (
                  <AddrRow label={request.toLabel ?? 'To'} value={shortAddr(request.toAddress, 8)} />
                ) : null}
                <AddrRow label="Network" value={request.network} />
              </View>

              {request.rows.map((r) => (
                <View key={r.label} style={styles.row}>
                  <Text style={styles.rowLabel}>{r.label}</Text>
                  <Text style={[styles.rowValue, r.danger && styles.rowDanger]}>{r.value}</Text>
                </View>
              ))}

              {details.length > 0 ? (
                <>
                  <Pressable
                    style={styles.detailsToggle}
                    onPress={() => setDetailsOpen((v) => !v)}
                    accessibilityLabel={detailsOpen ? 'Hide details' : 'Show details'}
                  >
                    <Text style={styles.detailsToggleText}>Details</Text>
                    <ChevronDown size={14} color={COLORS.textMuted} style={detailsOpen ? styles.detailsChevronOpen : undefined} />
                  </Pressable>
                  {detailsOpen
                    ? details.map((r) => (
                        <View key={r.label} style={styles.row}>
                          <Text style={styles.rowLabel}>{r.label}</Text>
                          <Text style={[styles.rowValue, r.danger && styles.rowDanger]}>{r.value}</Text>
                        </View>
                      ))
                    : null}
                </>
              ) : null}

              {request.warning ? (
                <View style={styles.warnBox}>
                  <AlertTriangle size={16} color="#B45309" />
                  <Text style={styles.warnText}>{request.warning}</Text>
                </View>
              ) : null}

              {signError && phase === 'review' ? (
                <>
                  <View style={styles.warnBox}>
                    <AlertTriangle size={16} color="#B45309" />
                    <Text style={styles.warnText}>{signError}</Text>
                  </View>
                  <Btn
                    label="Retry"
                    variant="primary"
                    onPress={() => {
                      const creds = lastCredentials.current;
                      if (creds) void signWith(creds.password, creds.viaBiometrics);
                    }}
                    style={styles.retryBtn}
                  />
                </>
              ) : null}

              {signingBlocked ? (
                <>
                  <View style={styles.warnBox}>
                    <AlertTriangle size={16} color="#B45309" />
                    <Text style={styles.warnText}>
                      Maintenance is on — signing is paused. Nothing can be sent right now.
                      {maintenanceMessage !== '' ? ` ${maintenanceMessage}` : ''}
                    </Text>
                  </View>
                  <View style={styles.actions}>
                    <Btn label="Close" variant="ghost" onPress={close} style={styles.actionBtn} />
                  </View>
                </>
              ) : (
                <View style={styles.actions}>
                  <Btn label="Cancel" variant="ghost" onPress={close} disabled={phase === 'signing'} style={styles.actionBtn} />
                  <Btn
                    label={phase === 'signing' ? 'Signing…' : request.actionLabel}
                    variant="primary"
                    onPress={handleActionPress}
                    disabled={phase === 'signing'}
                    loading={phase === 'signing'}
                    style={styles.actionBtn}
                  />
                </View>
              )}
            </>
          )}
        </View>
      </BottomSheet>

      <AuthModal
        visible={authOpen}
        biometricsEnabled={biometricsEnabled}
        actionLabel={request?.actionLabel ?? 'Sign & Send'}
        error={authError}
        onCancel={() => {
          if (phase === 'signing') return; // never dismiss mid-send
          setAuthOpen(false);
          setAuthError(null);
        }}
        onAuthenticated={(password, viaBiometrics) => void signWith(password, viaBiometrics)}
      />
    </>
  );
}

function AddrRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.addrRow}>
      <Text style={styles.addrLabel}>{label}</Text>
      <Text style={styles.addrValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  actionBtn: { flex: 1 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 16 },
  addrCard: {
    backgroundColor: COLORS.bgMuted,
    borderRadius: 12,
    marginTop: 12,
    padding: 10,
  },
  addrLabel: { color: COLORS.textMuted, fontSize: 12 },
  addrRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 },
  addrValue: { color: COLORS.text, fontSize: 12, fontWeight: '700' },
  detailsChevronOpen: { transform: [{ rotate: '180deg' }] },
  detailsToggle: { alignItems: 'center', flexDirection: 'row', gap: 4, marginTop: 8, paddingVertical: 4 },
  detailsToggleText: { color: COLORS.textMuted, fontSize: 12, fontWeight: '700' },
  doneBtn: { marginTop: 16, width: '100%' },
  explorerBtn: { alignItems: 'center', flexDirection: 'row', gap: 6, marginTop: 12 },
  explorerText: { color: COLORS.navy, fontSize: 13, fontWeight: '700' },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5 },
  rowDanger: { color: COLORS.red },
  rowLabel: { color: COLORS.textMuted, fontSize: 12 },
  rowValue: { color: COLORS.text, fontSize: 12, fontWeight: '700', textAlign: 'right' },
  retryBtn: { marginTop: 8, width: '100%' },
  successSub: { color: COLORS.textMuted, fontSize: 12, marginTop: 4 },
  successTitle: { color: COLORS.text, fontSize: 16, fontWeight: '800', marginTop: 10 },
  successWrap: { alignItems: 'center', paddingVertical: 16 },
  warnBox: {
    alignItems: 'center',
    backgroundColor: COLORS.amberSoft,
    borderRadius: 12,
    flexDirection: 'row',
    gap: 8,
    marginTop: 12,
    padding: 10,
  },
  warnText: { color: '#92400E', flex: 1, fontSize: 12, lineHeight: 17 },
});
