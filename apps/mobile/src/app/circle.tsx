/**
 * Screen — Circle wallet on Arc.
 *
 * Wallet on Arc with no seed phrase: the user approves every
 * transaction with their Circle PIN. Circle is available once it is
 * set up; until then this screen says so honestly and creates
 * nothing: no fake wallet, no fake balance.
 *
 * Balance is read live (existing fetchBalances) — never stored,
 * never invented. This wallet alone cannot auto-sell; auto-sell
 * needs a Vault lock (see the Vault screen).
 */
import { useCallback, useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BadgeCheck, ShieldCheck, Wallet as WalletIcon } from 'lucide-react-native';
import { COLORS } from '../theme';
import { useCircleWallet } from '../store/CircleWalletContext';
import { useAppOptional } from '../store/AppContext';
import { getChain, getChainDisplayName } from '../lib/chains';
import { trustWalletNativeLogoUrl } from '../lib/tokenLogos';
import { fetchBalances, type TokenBalance } from '../lib/balances';
import { isValidEvmAddress } from '../lib/wallet';
import { fmtDateTime, fmtNum, fmtUsd } from '../lib/format';
import { CIRCLE_AUTH_METHOD_LABELS, type CircleSocialProvider } from '../lib/circle';
import { isCircleUsycYieldVisible, USYC_YIELD_UNAVAILABLE_BODY, USYC_YIELD_UNAVAILABLE_TITLE } from '../lib/circleTokens';
import { GATEWAY_CHAINS, GATEWAY_WITHDRAWAL_DELAY_MS } from '../lib/gateway';
import { Btn, Card, EmptyState, RiskNote, ScreenHeader, Skeleton, centeredContent } from '../components/ui';
import { TokenLogo } from '../components/TokenLogo';

export default function CircleWalletScreen() {
  const insets = useSafeAreaInsets();
  const circle = useCircleWallet();
  // The ARC gate comes from the live-polled admin sync (AppContext
  // refreshes it every ~45s, so ARC appears within one poll of the
  // admin switching it on); the Circle provider's own copy is the
  // fallback before the first sync lands.
  const app = useAppOptional();
  const arcGate = app?.circleArc ?? circle.circleArc;
  // USYC yield gate — same live-polled admin sync as the ARC gate,
  // with the Circle provider's copy as the fallback before the first
  // sync lands. Default OFF: the section below renders only when the
  // switch is on, and its content is the honest unavailable state
  // (no yield figures, no buy / redeem — see lib/circleTokens.ts).
  const usycYieldGate = app?.circleUsycYield ?? circle.circleUsycYield;
  // Circle product switches — same live-polled admin sync (Admin →
  // Circle Products). A switched-off product hides its section
  // within one poll (~45s); the provider's copy is the fallback
  // before the first sync lands.
  const products = app?.circleProducts ?? circle.circleProducts;
  // Full default token list (USDC native row + EURC / cirBTC,
  // plus ARC when the gate allows it) — balances read live from the
  // Arc RPC via the shared list (lib/circleTokens.ts), never stored.
  const [tokens, setTokens] = useState<TokenBalance[]>([]);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [loadingBalance, setLoadingBalance] = useState(false);
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [sendError, setSendError] = useState('');
  const [sentHash, setSentHash] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [gwDepositAmount, setGwDepositAmount] = useState('');
  const [gwSendAmount, setGwSendAmount] = useState('');
  const [gwDest, setGwDest] = useState('ethereum');
  const [gwError, setGwError] = useState('');
  const [gwDone, setGwDone] = useState('');
  const [gwNote, setGwNote] = useState('');
  // Gateway withdrawal (7-day flow): amount input + local result
  // lines. The in-progress record lives in the provider.
  const [gwWithdrawAmount, setGwWithdrawAmount] = useState('');
  const [gwWithdrawError, setGwWithdrawError] = useState('');
  const [gwWithdrawDone, setGwWithdrawDone] = useState('');
  // Social / email sign-in (only the methods the admin switched on
  // are offered — see circle.visibleAuthMethods). PIN stays the
  // default method and is shown above this section.
  const [signInEmail, setSignInEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [signInError, setSignInError] = useState('');

  const address = circle.activeWallet?.address ?? '';
  const arc = getChain('arc-mainnet');
  // The Arc USDC row (the native row) drives Send USDC and the
  // Gateway deposit — the other rows are listing only.
  const usdc = tokens.find((t) => t.address === '') ?? tokens.find((t) => t.symbol === 'USDC') ?? null;

  const refreshBalance = useCallback(async () => {
    if (!address) return;
    setLoadingBalance(true);
    setBalanceError(null);
    try {
      const res = await fetchBalances('arc-mainnet', address, [], undefined, arcGate, products);
      setTokens(res.tokens);
      // Arc's native gas asset IS USDC (6 decimals) — the native row.
      const native = res.tokens.find((t) => t.address === '') ?? res.tokens.find((t) => t.symbol === 'USDC') ?? null;
      // Only report an error when no usable balance came back — a
      // successful read must not show an error underneath it.
      setBalanceError(native ? null : 'Could not load the balance. Check your connection and try again.');
    } catch {
      setBalanceError('Could not load the balance. Check your connection and try again.');
    } finally {
      setLoadingBalance(false);
    }
  }, [address, arcGate, products]);

  useEffect(() => {
    // No address = no Circle wallet: the balance card is hidden in
    // that state, so there is nothing stale to clear here.
    if (!address) return;
    void (async () => {
      await refreshBalance();
    })();
  }, [address, refreshBalance]);

  useEffect(() => {
    if (!address) return;
    void circle.refreshUnifiedBalance();
    void circle.refreshGatewayWithdrawal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address]);

  async function handleCreateWallet() {
    setLocalError(null);
    try {
      await circle.createWallet();
    } catch {
      setLocalError('Could not create the wallet. Try again.');
    }
  }

  async function handleSetupPin() {
    setLocalError(null);
    try {
      await circle.setupPin();
    } catch {
      setLocalError('PIN setup did not work. Try again.');
    }
  }

  async function handleSocial(provider: CircleSocialProvider) {
    setSignInError('');
    try {
      await circle.loginWithSocial(provider);
    } catch {
      setSignInError('Sign-in did not work. Try again.');
    }
  }

  async function handleEmailStart() {
    setSignInError('');
    try {
      await circle.loginWithEmailStart(signInEmail);
    } catch (e) {
      setSignInError(e instanceof Error ? e.message : 'Could not send the code. Try again.');
    }
  }

  async function handleEmailVerify() {
    setSignInError('');
    try {
      await circle.loginWithEmailVerify(otpCode);
      setOtpCode('');
    } catch (e) {
      setSignInError(e instanceof Error ? e.message : 'That code did not work. Try again.');
    }
  }

  async function handleSend() {
    setSendError('');
    setSentHash(null);
    if (!isValidEvmAddress(to)) {
      setSendError('That does not look like a valid recipient address.');
      return;
    }
    const amt = parseFloat(amount);
    if (!(amt > 0)) {
      setSendError('Enter an amount greater than 0.');
      return;
    }
    if (usdc && amt > usdc.balance) {
      setSendError(`Insufficient balance — you have ${fmtNum(usdc.balance)} USDC on Arc.`);
      return;
    }
    try {
      const hash = await circle.sendUsdc(to.trim(), amt);
      setSentHash(hash);
      setTo('');
      setAmount('');
      await refreshBalance();
    } catch {
      setSendError('Could not send. Nothing was sent.');
    }
  }

  async function handleDeposit() {
    setGwError('');
    setGwDone('');
    setGwNote('');
    const amt = parseFloat(gwDepositAmount);
    if (!(amt > 0)) {
      setGwError('Enter an amount greater than 0.');
      return;
    }
    if (usdc && amt > usdc.balance) {
      setGwError(`Insufficient balance — you have ${fmtNum(usdc.balance)} USDC on Arc.`);
      return;
    }
    try {
      await circle.depositToUnifiedBalance(amt);
      setGwDone(`Added ${fmtNum(amt)} USDC to your balance.`);
      setGwDepositAmount('');
    } catch (e) {
      setGwError(e instanceof Error ? e.message : 'Could not add to your balance. Nothing was moved.');
    }
  }

  async function handleStartWithdrawal() {
    setGwWithdrawError('');
    setGwWithdrawDone('');
    const amt = parseFloat(gwWithdrawAmount);
    if (!(amt > 0)) {
      setGwWithdrawError('Enter an amount greater than 0.');
      return;
    }
    const available = circle.unifiedBalance ? parseFloat(circle.unifiedBalance.available) : 0;
    if (amt > available) {
      setGwWithdrawError(`You have ${fmtNum(available)} USDC available to use — add more to your balance first.`);
      return;
    }
    try {
      await circle.initiateGatewayWithdrawal(amt);
      setGwWithdrawDone(`Withdrawal started — ${fmtNum(amt)} USDC will be ready to collect in about 7 days.`);
      setGwWithdrawAmount('');
    } catch (e) {
      setGwWithdrawError(e instanceof Error ? e.message : 'Could not start the withdrawal. Nothing was moved.');
    }
  }

  async function handleCollectWithdrawal() {
    setGwWithdrawError('');
    setGwWithdrawDone('');
    try {
      await circle.completeGatewayWithdrawal();
      setGwWithdrawDone('Collected — the USDC is back in your Circle wallet on Arc.');
      await refreshBalance();
    } catch (e) {
      setGwWithdrawError(e instanceof Error ? e.message : 'Could not collect the withdrawal. Nothing was moved.');
    }
  }

  async function handleSendAnywhere() {
    setGwError('');
    setGwDone('');
    const amt = parseFloat(gwSendAmount);
    if (!(amt > 0)) {
      setGwError('Enter an amount greater than 0.');
      return;
    }
    const available = circle.unifiedBalance ? parseFloat(circle.unifiedBalance.available) : 0;
    if (amt > available) {
      setGwError(`You have ${fmtNum(available)} USDC available to use — add more to your balance first.`);
      return;
    }
    const dest = GATEWAY_CHAINS.find((c) => c.id === gwDest);
    setGwNote('Waiting for approval — this can take a minute or two. Keep the app open.');
    try {
      const res = await circle.sendUnifiedBalance({ destinationChainId: gwDest, amountUsdc: amt });
      setGwNote('');
      if (res.status === 'finalized') {
        setGwDone(`Sent — your dollars are on ${dest?.name ?? 'the destination'} now.`);
        setGwSendAmount('');
      } else if (res.status === 'expired') {
        setGwError('That attempt expired before it finished — nothing was sent. Try again.');
      } else if (res.status === 'failed') {
        setGwError('That send did not go through — nothing was sent. Try again.');
      } else {
        setGwDone('Sent — still confirming on the other side. Check your balance there in a minute.');
        setGwSendAmount('');
      }
    } catch (e) {
      setGwNote('');
      setGwError(e instanceof Error ? e.message : 'Could not send. Nothing was sent.');
    }
  }

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={insets.top}>
      <ScrollView
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.inner, centeredContent, { paddingTop: 12 + insets.top, paddingBottom: 32 + insets.bottom }]}
      >
        <ScreenHeader title="Circle Wallet" sub="Arc · No seed phrase" onBack={() => router.back()} />
        <View style={styles.gap} />

        <Card>
          <View style={styles.row}>
            <View style={styles.iconWrap}>
              <ShieldCheck size={18} color={COLORS.mintDark} />
            </View>
            <View style={styles.rowMid}>
              <Text style={styles.cardTitle}>Circle wallet</Text>
              <Text style={styles.cardBody}>
                A wallet on Arc with no seed phrase. You approve every transaction with your Circle PIN — there is
                nothing to back up or lose.
              </Text>
            </View>
          </View>
        </Card>

        <Card>
          <View style={styles.row}>
            <View style={styles.iconWrap}>
              <WalletIcon size={18} color={COLORS.mintDark} />
            </View>
            <View style={styles.rowMid}>
              <Text style={styles.cardTitle}>Arc wallet</Text>
              <Text style={styles.cardBody}>
                Wallet on Arc. Fees are paid in USDC.
              </Text>
            </View>
          </View>
          {!circle.ready ? (
            <EmptyState
              title="Circle is not available here"
              body={circle.statusMessage}
              actionLabel="Check again"
              onAction={() => void circle.refreshStatus()}
            />
          ) : !circle.activeWallet ? (
            <View>
              <Text style={styles.body}>No Circle wallet on this device yet.</Text>
              <View style={styles.gap} />
              {circle.visibleAuthMethods.includes('pin') ? (
                <>
                  <Btn label={circle.busy ? 'Working…' : 'Create Arc Wallet'} onPress={handleCreateWallet} disabled={circle.busy} loading={circle.busy} />
                  <View style={styles.gap} />
                  <Btn label="Set PIN" variant="ghost" onPress={handleSetupPin} disabled={circle.busy} />
                  <Text style={styles.hint}>Creating a wallet opens the Circle PIN setup — set your PIN first if asked.</Text>
                </>
              ) : null}
              {/* Sign in with a provider or a code — only the methods
                  the admin switched on are offered here. PIN above
                  stays the default method. */}
              {circle.visibleAuthMethods.some((m) => m !== 'pin') ? (
                <View>
                  <Text style={styles.label}>OR SIGN IN</Text>
                  {(circle.visibleAuthMethods.filter((m) => m === 'google' || m === 'apple' || m === 'facebook') as ('google' | 'apple' | 'facebook')[]).map((m) => {
                    const provider = (m === 'google' ? 'Google' : m === 'apple' ? 'Apple' : 'Facebook') as CircleSocialProvider;
                    return (
                      <View key={m}>
                        <View style={styles.gap} />
                        <Btn
                          label={`Continue with ${CIRCLE_AUTH_METHOD_LABELS[m]}`}
                          variant="ghost"
                          onPress={() => void handleSocial(provider)}
                          disabled={circle.busy}
                        />
                      </View>
                    );
                  })}
                  {circle.visibleAuthMethods.includes('emailOtp') ? (
                    <View>
                      {circle.emailLogin ? (
                        <View>
                          <Text style={styles.hint}>A code was sent to {circle.emailLogin.email}.</Text>
                          <Text style={styles.label}>CODE FROM THE EMAIL</Text>
                          <TextInput
                            style={styles.input}
                            value={otpCode}
                            onChangeText={setOtpCode}
                            placeholder="6-digit code"
                            placeholderTextColor={COLORS.textMuted}
                            keyboardType="number-pad"
                            autoCapitalize="none"
                            autoCorrect={false}
                            maxLength={6}
                          />
                          <View style={styles.gap} />
                          <Btn
                            label={circle.busy ? 'Working…' : 'Verify code'}
                            onPress={handleEmailVerify}
                            disabled={circle.busy || otpCode.length !== 6}
                            loading={circle.busy}
                          />
                          <View style={styles.gap} />
                          <Btn
                            label="Use a different email"
                            variant="ghost"
                            onPress={() => {
                              circle.loginWithEmailCancel();
                              setOtpCode('');
                            }}
                            disabled={circle.busy}
                          />
                        </View>
                      ) : (
                        <View>
                          <Text style={styles.label}>EMAIL ADDRESS</Text>
                          <TextInput
                            style={styles.input}
                            value={signInEmail}
                            onChangeText={setSignInEmail}
                            placeholder="you@example.com"
                            placeholderTextColor={COLORS.textMuted}
                            keyboardType="email-address"
                            autoCapitalize="none"
                            autoCorrect={false}
                          />
                          <View style={styles.gap} />
                          <Btn
                            label={circle.busy ? 'Working…' : 'Send code'}
                            variant="ghost"
                            onPress={handleEmailStart}
                            disabled={circle.busy || !signInEmail}
                            loading={circle.busy}
                          />
                        </View>
                      )}
                    </View>
                  ) : null}
                  {signInError ? <Text style={styles.warn}>{signInError}</Text> : null}
                </View>
              ) : null}
              {!circle.visibleAuthMethods.includes('pin') && !circle.visibleAuthMethods.some((m) => m !== 'pin') ? (
                <Text style={styles.hint}>No sign-in method is set up yet.</Text>
              ) : null}
            </View>
          ) : (
            <View>
              <Text style={styles.label}>WALLET ADDRESS</Text>
              <Text style={styles.address} selectable>{address}</Text>
              {circle.loginIdentity && (circle.loginIdentity.email || circle.loginIdentity.provider) ? (
                <Text style={styles.hint}>
                  Signed in
                  {circle.loginIdentity.provider ? ` with ${circle.loginIdentity.provider}` : ''}
                  {circle.loginIdentity.email ? ` as ${circle.loginIdentity.email}` : ''}.
                </Text>
              ) : null}
              <Text style={styles.label}>YOUR TOKENS · ARC</Text>
              {loadingBalance && tokens.length === 0 ? (
                <Skeleton height={30} width={150} />
              ) : tokens.length > 0 ? (
                <View>
                  {tokens.map((t) => (
                    <View key={t.address || 'native'} style={styles.tokenRow}>
                      <TokenLogo chainId="arc-mainnet" address={t.address} symbol={t.symbol} size={36} logoUrl={t.logoUrl} />
                      <View style={styles.tokenMid}>
                        <View style={styles.tokenNameRow}>
                          <Text style={styles.tokenSymbol}>{t.symbol}</Text>
                          {t.verified ? <BadgeCheck size={13} color={COLORS.mintDark} /> : null}
                        </View>
                        <Text style={styles.tokenName} numberOfLines={1}>{t.name}</Text>
                      </View>
                      <View style={styles.tokenRight}>
                        <Text style={styles.tokenBalance} numberOfLines={1}>
                          {fmtNum(t.balance, 4)} {t.symbol}
                        </Text>
                        <Text style={styles.tokenValue} numberOfLines={1}>
                          {t.priceUsd !== null ? fmtUsd(t.balance * t.priceUsd) : 'Price unavailable'}
                        </Text>
                      </View>
                    </View>
                  ))}
                </View>
              ) : (
                <Text style={styles.balance}>—</Text>
              )}
              {balanceError ? <Text style={styles.warn}>{balanceError}</Text> : null}
              <Text style={styles.hint}>Live balances, read from Arc.</Text>
              <View style={styles.gap} />
              <Btn label="Refresh Balance" variant="ghost" onPress={() => void refreshBalance()} disabled={loadingBalance} />
              <View style={styles.gap} />
              {/* No PIN for social / email sign-ins — they authenticate
                  with their provider / code, not a PIN. */}
              {circle.authMethod !== 'social' && circle.authMethod !== 'email' ? (
                <Btn label="Set / Change PIN" variant="ghost" onPress={handleSetupPin} disabled={circle.busy} />
              ) : null}
            </View>
          )}
          {localError ? <Text style={styles.warn}>{localError}</Text> : null}
          {circle.error ? <Text style={styles.warn}>{circle.error}</Text> : null}
        </Card>

        {circle.ready && circle.activeWallet ? (
          <>
          <Card>
            <Text style={styles.cardTitle}>Send USDC on Arc</Text>
            <Text style={styles.cardBody}>
              Sends from your Circle wallet. You approve the transfer with your Circle PIN — nothing is sent until
              you approve it.
            </Text>
            <Text style={styles.label}>RECIPIENT ADDRESS</Text>
            <TextInput
              style={styles.input}
              value={to}
              onChangeText={setTo}
              placeholder="0x…"
              placeholderTextColor={COLORS.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Text style={styles.label}>AMOUNT (USDC)</Text>
            <TextInput
              style={styles.input}
              value={amount}
              onChangeText={setAmount}
              placeholder="0.00"
              placeholderTextColor={COLORS.textMuted}
              keyboardType="decimal-pad"
            />
            {usdc ? <Text style={styles.hint}>Available: {fmtNum(usdc.balance)} USDC</Text> : null}
            {sendError ? <Text style={styles.warn}>{sendError}</Text> : null}
            {sentHash ? (
              <Text style={styles.ok}>Sent.</Text>
            ) : null}
            <View style={styles.gap} />
            <Btn
              label={circle.busy ? 'Waiting for approval…' : 'Send'}
              onPress={handleSend}
              disabled={circle.busy || !to || !amount}
              loading={circle.busy}
            />
          </Card>

          {products.gateway ? (
          <>
          <Card>
            <Text style={styles.cardTitle}>One balance, every chain</Text>
            <Text style={styles.cardBody}>
              Add dollars from Arc to one balance you can use on any supported chain — Arc, Ethereum, Base, Polygon
              or Arbitrum. Only what you add here is in this balance.
            </Text>
            <Text style={styles.label}>AVAILABLE TO USE</Text>
            {circle.unifiedBalanceLoading && !circle.unifiedBalance ? (
              <Skeleton height={30} width={150} />
            ) : circle.unifiedBalance ? (
              <Text style={styles.balance}>{fmtNum(parseFloat(circle.unifiedBalance.available))} USDC</Text>
            ) : (
              <Text style={styles.balance}>—</Text>
            )}
            {circle.unifiedBalance ? (
              <Text style={styles.hint}>Total added: {fmtNum(parseFloat(circle.unifiedBalance.total))} USDC · live balance</Text>
            ) : null}
            <View style={styles.gap} />
            <Btn label="Refresh Balance" variant="ghost" onPress={() => void circle.refreshUnifiedBalance()} disabled={circle.unifiedBalanceLoading} />
            <Text style={styles.label}>ADD FROM ARC (USDC)</Text>
            <TextInput
              style={styles.input}
              value={gwDepositAmount}
              onChangeText={setGwDepositAmount}
              placeholder="0.00"
              placeholderTextColor={COLORS.textMuted}
              keyboardType="decimal-pad"
            />
            {usdc ? <Text style={styles.hint}>On Arc: {fmtNum(usdc.balance)} USDC</Text> : null}
            <Text style={styles.hint}>
              Your Arc USDC moves into your balance. It stays yours — it just becomes usable everywhere.
            </Text>
            <View style={styles.gap} />
            <Btn
              label={circle.busy ? 'Waiting for approval…' : 'Add to your balance'}
              onPress={handleDeposit}
              disabled={circle.busy || !gwDepositAmount}
              loading={circle.busy}
            />
            <Text style={styles.hint}>
              Taking dollars out of your balance back to a wallet takes up to 7 days.
            </Text>
            {/* Withdrawal (Task 2a) — the 7-day trustless path out of
                the unified balance. Starting it moves the amount out
                of the available balance at once; collecting it only
                becomes possible after the delay. Never instant. */}
            <Text style={styles.label}>TAKE DOLLARS OUT</Text>
            {circle.gatewayWithdrawal ? (
              <View>
                <Text style={styles.body}>
                  Withdrawing {fmtNum(parseFloat(circle.gatewayWithdrawal.amountUsdc))} USDC.
                  {circle.gatewayWithdrawal.status === 'ready'
                    ? ' Ready to collect now.'
                    : ` Ready about ${fmtDateTime(circle.gatewayWithdrawal.initiatedAt + GATEWAY_WITHDRAWAL_DELAY_MS)}.`}
                </Text>
                {circle.gatewayWithdrawal.status === 'ready' ? (
                  <View>
                    <View style={styles.gap} />
                    <Btn
                      label={circle.busy ? 'Waiting for approval…' : 'Collect to your wallet'}
                      onPress={handleCollectWithdrawal}
                      disabled={circle.busy}
                      loading={circle.busy}
                    />
                  </View>
                ) : (
                  <View>
                    <View style={styles.gap} />
                    <Btn
                      label="Check status"
                      variant="ghost"
                      onPress={() => void circle.refreshGatewayWithdrawal()}
                      disabled={circle.gatewayWithdrawalLoading}
                    />
                  </View>
                )}
              </View>
            ) : (
              <View>
                <TextInput
                  style={styles.input}
                  value={gwWithdrawAmount}
                  onChangeText={setGwWithdrawAmount}
                  placeholder="0.00"
                  placeholderTextColor={COLORS.textMuted}
                  keyboardType="decimal-pad"
                />
                {circle.unifiedBalance ? (
                  <Text style={styles.hint}>Available to use: {fmtNum(parseFloat(circle.unifiedBalance.available))} USDC</Text>
                ) : null}
                <Text style={styles.hint}>
                  The amount leaves your available balance straight away and can be collected about 7 days later.
                  Starting a second withdrawal while one is in progress would restart the wait, so only one runs at a time.
                </Text>
                <View style={styles.gap} />
                <Btn
                  label={circle.busy ? 'Waiting for approval…' : 'Start withdrawal'}
                  variant="ghost"
                  onPress={handleStartWithdrawal}
                  disabled={circle.busy || !gwWithdrawAmount}
                  loading={circle.busy}
                />
              </View>
            )}
            {gwWithdrawError ? <Text style={styles.warn}>{gwWithdrawError}</Text> : null}
            {gwWithdrawDone ? <Text style={styles.ok}>{gwWithdrawDone}</Text> : null}
          </Card>

          <Card>
            <Text style={styles.cardTitle}>Use your dollars anywhere</Text>
            <Text style={styles.cardBody}>
              Send from your balance to any chain. You approve it with your Circle PIN, and it arrives in your
              wallet on that chain.
            </Text>
            <Text style={styles.label}>SEND TO</Text>
            <View style={styles.chipRow}>
              {GATEWAY_CHAINS.map((c) => (
                <TouchableOpacity
                  key={c.id}
                  style={[styles.destChip, gwDest === c.id && styles.destChipActive]}
                  onPress={() => setGwDest(c.id)}
                  disabled={circle.busy}
                >
                  <Text style={[styles.destChipText, gwDest === c.id && styles.destChipTextActive]}>{c.name}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={styles.label}>AMOUNT (USDC)</Text>
            <TextInput
              style={styles.input}
              value={gwSendAmount}
              onChangeText={setGwSendAmount}
              placeholder="0.00"
              placeholderTextColor={COLORS.textMuted}
              keyboardType="decimal-pad"
            />
            {circle.unifiedBalance ? (
              <Text style={styles.hint}>Available to use: {fmtNum(parseFloat(circle.unifiedBalance.available))} USDC</Text>
            ) : null}
            <Text style={styles.hint}>No fee — sending from Arc is free.</Text>
            {gwError ? <Text style={styles.warn}>{gwError}</Text> : null}
            {gwDone ? <Text style={styles.ok}>{gwDone}</Text> : null}
            {gwNote ? <Text style={styles.hint}>{gwNote}</Text> : null}
            <View style={styles.gap} />
            <Btn
              label={circle.busy ? 'Waiting for approval…' : 'Send'}
              onPress={handleSendAnywhere}
              disabled={circle.busy || !gwSendAmount}
              loading={circle.busy}
            />
          </Card>
          </>
          ) : null}

          {/* USYC yield (Item 5) — visible ONLY when the admin switch
              is on. The content is the honest unavailable state: USYC
              is institutional-only and this wallet has not been
              confirmed approved for it, so no yield figure and no
              buy / redeem action is shown. The USYC row above keeps
              its item-2 "not available yet" note either way. */}
          {isCircleUsycYieldVisible(usycYieldGate) ? (
            <Card>
              <Text style={styles.cardTitle}>USYC yield</Text>
              <Text style={styles.cardBody}>{USYC_YIELD_UNAVAILABLE_TITLE}. {USYC_YIELD_UNAVAILABLE_BODY}</Text>
            </Card>
          ) : null}
          </>
        ) : null}

        <Card>
          <Text style={styles.cardTitle}>What this wallet cannot do</Text>
          <Text style={styles.cardBody}>
            This wallet cannot sell automatically. To sell automatically when a price target is hit, lock your
            tokens in the Vault.
          </Text>
          <View style={styles.networkRow}>
            <TokenLogo chainId={arc.id} address="" symbol={arc.nativeSymbol} size={20} fallbackTone="light" logoUrl={trustWalletNativeLogoUrl(arc.id) ?? undefined} />
            <Text style={styles.cardBody}>Network: {getChainDisplayName(arc)}</Text>
          </View>
        </Card>

        <RiskNote text="Stelix cannot recover your PIN. Crypto prices can fall as well as rise. Only send funds you understand the risks of holding." />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  address: { color: COLORS.text, fontSize: 12, marginTop: 4 },
  balance: { color: COLORS.text, fontSize: 30, fontWeight: '800', marginTop: 4 },
  body: { color: COLORS.textMuted, fontSize: 14, lineHeight: 20, marginTop: 8 },
  cardBody: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, marginTop: 2 },
  cardTitle: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  destChip: {
    borderColor: COLORS.border,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  destChipActive: { backgroundColor: COLORS.navy, borderColor: COLORS.navy },
  destChipText: { color: COLORS.text, fontSize: 13, fontWeight: '600' },
  destChipTextActive: { color: '#FFFFFF' },
  gap: { height: 10 },
  hint: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, marginTop: 6 },
  iconWrap: {
    alignItems: 'center',
    backgroundColor: COLORS.mintSoft,
    borderRadius: 999,
    height: 32,
    justifyContent: 'center',
    width: 32,
  },
  networkRow: { alignItems: 'center', flexDirection: 'row', gap: 6, marginTop: 2 },
  inner: { padding: 16 },
  input: {
    borderColor: COLORS.border,
    borderRadius: 12,
    borderWidth: 1,
    color: COLORS.text,
    fontSize: 14,
    marginTop: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  label: { color: COLORS.textMuted, fontSize: 11, fontWeight: '700', letterSpacing: 0.5, marginTop: 12 },
  ok: { color: COLORS.mintDark, fontSize: 12, lineHeight: 17, marginTop: 8 },
  root: { backgroundColor: COLORS.bg, flex: 1 },
  row: { alignItems: 'flex-start', flexDirection: 'row', gap: 10 },
  rowMid: { flex: 1 },
  tokenBalance: { color: COLORS.text, fontSize: 13, fontWeight: '700', textAlign: 'right' },
  tokenMid: { flex: 1, minWidth: 0 },
  tokenName: { color: COLORS.textMuted, fontSize: 12, marginTop: 1 },
  tokenNameRow: { alignItems: 'center', flexDirection: 'row', gap: 5 },
  tokenRight: { alignItems: 'flex-end', flexShrink: 1 },
  tokenRow: {
    alignItems: 'center',
    borderBottomColor: COLORS.border,
    borderBottomWidth: 1,
    flexDirection: 'row',
    gap: 10,
    paddingVertical: 10,
  },
  tokenSymbol: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  tokenValue: { color: COLORS.textMuted, fontSize: 12, marginTop: 2, textAlign: 'right' },
  warn: { color: COLORS.red, fontSize: 12, lineHeight: 17, marginTop: 8 },
});
