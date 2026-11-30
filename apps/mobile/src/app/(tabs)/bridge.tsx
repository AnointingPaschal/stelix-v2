/** Bridge — move tokens between chains.
 *
 *  Two flows live here, side by side:
 *  - USDC: the Circle burn-and-mint flow (lib/cctp.ts) — USDC only,
 *    between the chains Circle supports. Three steps, each explained
 *    before signing: send, wait, collect. Gas is paid on both chains.
 *  - Any token: the normal bridge (lib/bridge.ts) — BNB, USDT, WKC,
 *    USDC and any imported token, between every chain the wallet
 *    serves, including BNB. One signing: the quote is fetched live,
 *    the token is approved only when needed, and the transfer is
 *    tracked until it lands.
 *  The tab never dead-ends: when a route cannot be served, the
 *  closest working alternative is offered instead.
 *  Signing uses the self-custody wallet; there is no password field
 *  on this page — signing happens only in the shared
 *  SignTransactionModal. If the page is left mid-transfer, the
 *  transaction stays in History and the transfer can be checked
 *  again from it. */
import { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowDownUp, ChevronDown } from 'lucide-react-native';
import { ethers } from 'ethers';
import { COLORS } from '../../theme';
import { useApp } from '../../store/AppContext';
import { useCircleWalletOptional } from '../../store/CircleWalletContext';
import { isCircleWalletKind } from '../../lib/activeWalletKind';
import { GatewaySendCard } from '../../components/GatewaySendCard';
import { fmtNum, fmtUsd, shortAddress } from '../../lib/format';
import { getSignerForChain } from '../../lib/signer';
import { listRecentBridgeTxs, recordBroadcastTx, type LocalTxRecord } from '../../lib/localHistory';
import { buildBridgeReceivedAlert, buildBridgeSentAlert, fireActivityAlert } from '../../lib/activityAlerts';
import { getChain, getChainDisplayName } from '../../lib/chains';
import { trustWalletNativeLogoUrl } from '../../lib/tokenLogos';
import { getProvider, loadImportedTokens, type ImportedToken } from '../../lib/balances';
import {
  applyBridgeFee,
  approveUsdcIfNeeded,
  bridgeLegKind,
  burnUsdc,
  estimateBurnGas,
  estimateCctpTimeLabel,
  estimateMintGas,
  fetchFastFee,
  getUsdcBalance,
  isCctpSupported,
  mintUsdc,
  pollAttestation,
  resolveBridgeFee,
  supportedBridgeChains,
  transferUsdc,
  CCTP_FINALITY_FAST,
  CCTP_FINALITY_STANDARD,
  CCTP_V2_ADDRESSES,
  USDC_DECIMALS,
  type Attestation,
  type CctpChain,
  type FastFeeInfo,
} from '../../lib/cctp';
import {
  bridgeTokensForChain,
  executeBridge,
  findFallbackQuote,
  getBridgeQuote,
  getBridgeTokenBalance,
  pollBridgeStatus,
  supportedNormalBridgeChains,
  type BridgeStatusResult,
  type BridgeToken,
  type LifiQuote,
} from '../../lib/bridge';
import { BottomSheet, Btn, Card } from '../../components/ui';
import { AppHeader } from '../../components/AppShell';
import { TokenLogo } from '../../components/TokenLogo';
import {
  SignTransactionModal,
  type SignTxRequest,
  type SignTxResult,
} from '../../components/SignTransactionModal';

type Phase = 'form' | 'waiting' | 'ready' | 'done';
type Speed = 'standard' | 'fast';

function shortHash(hash: string): string {
  return hash.length > 16 ? `${hash.slice(0, 10)}…${hash.slice(-6)}` : hash;
}

/** Stacked chain + USDC logos, DexScreener-style: the chain's native
 *  asset logo big, the USDC logo as a small badge overlaid at the
 *  bottom-right corner. Both sides of the bridge show the same stack,
 *  so each side reads as "USDC on <chain>" at a glance. The chain
 *  logo resolves through TokenLogo (address '' = native asset) and the
 *  USDC logo through the chain's native USDC contract. */
function BridgeChainLogos({ chain, size = 44 }: { chain: CctpChain; size?: number }) {
  const badgeSize = Math.round(size * 0.45);
  return (
    <View style={[styles.logoStack, { width: size, height: size }]} testID={`bridge-logos-${chain.id}`}>
      <TokenLogo
        chainId={chain.id}
        address=""
        symbol={getChain(chain.id).nativeSymbol}
        size={size}
        fallbackTone="light"
      />
      <View style={[styles.logoBadge, { width: badgeSize, height: badgeSize, borderRadius: badgeSize / 2 }]}>
        <TokenLogo chainId={chain.id} address={chain.usdcAddress} symbol="USDC" size={badgeSize - 4} fallbackTone="light" />
      </View>
    </View>
  );
}

export default function Bridge() {
  const { availableChains, chain, address, settings, adminFees, addTx, refreshBalances, circleProducts, activeWalletKind } = useApp();
  const circle = useCircleWalletOptional();
  const insets = useSafeAreaInsets();

  const chains = useMemo(() => supportedBridgeChains(availableChains), [availableChains]);
  const [sourceId, setSourceId] = useState<string>(() =>
    chains.some((c) => c.id === chain.id) ? chain.id : (chains[0]?.id ?? ''),
  );
  const [destId, setDestId] = useState<string>(() => chains.find((c) => c.id !== sourceId)?.id ?? '');
  const [amount, setAmount] = useState('');
  const [speed, setSpeed] = useState<Speed>('standard');
  const [pickerSide, setPickerSide] = useState<'source' | 'dest' | null>(null);
  // 'usdc' = the USDC-only flow; 'any' = the normal bridge for any
  // token. A chain without USDC bridging (BNB) opens on 'any' so the
  // tab never dead-ends there.
  const [mode, setMode] = useState<'usdc' | 'any'>(() =>
    isCctpSupported(chain.id) ? 'usdc' : 'any',
  );
  // Circle Products switch (Admin → Circle Products): when the
  // CCTP / Bridge product is off, the USDC (Circle burn-and-mint)
  // mode goes away and the tab stays on the normal bridge — the
  // LI.FI bridge is not a Circle product, so it is untouched.
  useEffect(() => {
    if (!circleProducts.bridge && mode === 'usdc') setMode('any');
  }, [circleProducts.bridge, mode]);

  // undefined = still checking, null = unavailable.
  const [balance, setBalance] = useState<bigint | null | undefined>(undefined);
  const [fastFee, setFastFee] = useState<FastFeeInfo | null>(null);
  const [burnGas, setBurnGas] = useState<{ feeNative: string; symbol: string } | null>(null);
  const [mintGas, setMintGas] = useState<{ feeNative: string; symbol: string } | null>(null);
  const [formError, setFormError] = useState('');

  const [phase, setPhase] = useState<Phase>('form');
  const [burnHash, setBurnHash] = useState<string | null>(null);
  const [attestation, setAttestation] = useState<Attestation | null>(null);
  const [, setMintHash] = useState<string | null>(null);
  const [pollError, setPollError] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [burnModal, setBurnModal] = useState<SignTxRequest | null>(null);
  const [mintModal, setMintModal] = useState<SignTxRequest | null>(null);

  // Recent bridge transfers, from the local ledger only (type
  // 'bridge' — the burn leg and the collect leg the app recorded).
  // Reloaded whenever a flow starts / lands, so a finished bridge
  // shows up here without leaving the screen. Empty ledger = no
  // section, never invented rows.
  const [recentBridges, setRecentBridges] = useState<LocalTxRecord[]>([]);
  useEffect(() => {
    if (mode !== 'usdc') return;
    let cancelled = false;
    void listRecentBridgeTxs(5).then((rows) => {
      if (!cancelled) setRecentBridges(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [mode, phase]);

  const source: CctpChain | undefined = chains.find((c) => c.id === sourceId);
  const dest: CctpChain | undefined = chains.find((c) => c.id === destId);
  const amt = parseFloat(amount) || 0;
  const bridgeFee = useMemo(() => resolveBridgeFee(adminFees), [adminFees]);
  const amountRaw: bigint | null = useMemo(() => {
    if (amt <= 0) return null;
    try {
      return ethers.parseUnits(amount, USDC_DECIMALS);
    } catch {
      return null;
    }
  }, [amt, amount]);
  const feeSplit = useMemo(
    () => (amountRaw !== null ? applyBridgeFee(amountRaw, bridgeFee.feeBps) : null),
    [amountRaw, bridgeFee.feeBps],
  );
  const fastFeeAmount: bigint | null =
    speed === 'fast' && source?.fastAsSource
      ? (fastFee?.maxFee ?? fastFee?.minFee ?? null)
      : null;
  const receiveRaw: bigint | null =
    feeSplit !== null ? feeSplit.burnAmount - (fastFeeAmount ?? 0n) : null;
  const receiveHuman: number | null =
    receiveRaw !== null ? Number(ethers.formatUnits(receiveRaw, USDC_DECIMALS)) : null;
  const balanceHuman: number | null =
    balance !== null && balance !== undefined
      ? Number(ethers.formatUnits(balance, USDC_DECIMALS))
      : null;

  // --- Source USDC balance ---------------------------------------------
  useEffect(() => {
    if (!source || !address) return;
    let cancelled = false;
    void getUsdcBalance(source.id, address)
      .then((b) => {
        if (!cancelled) setBalance(b);
      })
      .catch(() => {
        if (!cancelled) setBalance(null);
      });
    return () => {
      cancelled = true;
    };
  }, [source, address]);

  // --- Live Fast fee (only when Fast is offered from the source) -------
  useEffect(() => {
    if (speed !== 'fast' || !source || !dest || !source.fastAsSource) return;
    let cancelled = false;
    void fetchFastFee({ sourceDomain: source.domain, destinationDomain: dest.domain }).then((f) => {
      if (!cancelled) setFastFee(f);
    });
    return () => {
      cancelled = true;
    };
  }, [speed, source, dest]);

  // --- Source gas estimate ----------------------------------------------
  useEffect(() => {
    if (!source || !dest || amountRaw === null || feeSplit === null) return;
    let cancelled = false;
    void (async () => {
      try {
        const gas = await estimateBurnGas(source.id, address, {
          amountRaw: feeSplit.burnAmount,
          destinationDomain: dest.domain,
          mintRecipient: address,
          burnToken: source.usdcAddress,
          maxFee: fastFeeAmount ?? 0n,
          minFinalityThreshold: speed === 'fast' ? CCTP_FINALITY_FAST : CCTP_FINALITY_STANDARD,
        });
        if (cancelled || gas === null) {
          if (!cancelled) setBurnGas(null);
          return;
        }
        const provider = getProvider(getChain(source.id));
        const feeData = await provider.getFeeData();
        const price = feeData.gasPrice ?? feeData.maxFeePerGas ?? null;
        if (cancelled) return;
        setBurnGas(
          price !== null
            ? { feeNative: ethers.formatEther(gas * price), symbol: getChain(source.id).nativeSymbol }
            : null,
        );
      } catch {
        if (!cancelled) setBurnGas(null);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source?.id, dest?.id, amountRaw, speed]);

  // --- Destination gas estimate (only once the attestation exists) -----
  useEffect(() => {
    if (phase !== 'ready' || !dest || !attestation) return;
    let cancelled = false;
    void (async () => {
      try {
        const gas = await estimateMintGas(dest.id, address, attestation.message, attestation.attestation);
        if (cancelled || gas === null) {
          if (!cancelled) setMintGas(null);
          return;
        }
        const provider = getProvider(getChain(dest.id));
        const feeData = await provider.getFeeData();
        const price = feeData.gasPrice ?? feeData.maxFeePerGas ?? null;
        if (cancelled) return;
        setMintGas(
          price !== null
            ? { feeNative: ethers.formatEther(gas * price), symbol: getChain(dest.id).nativeSymbol }
            : null,
        );
      } catch {
        if (!cancelled) setMintGas(null);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, dest?.id, attestation]);

  // --- Attestation polling ----------------------------------------------
  useEffect(() => {
    if (phase !== 'waiting' || !source || !burnHash) return;
    let cancelled = false;
    const tick = setInterval(() => setElapsed((e) => e + 1), 1000);
    void pollAttestation({ sourceDomain: source.domain, txHash: burnHash })
      .then((a) => {
        if (cancelled) return;
        setAttestation(a);
        setPollError('');
        setPhase('ready');
      })
      .catch((e) => {
        if (cancelled) return;
        setPollError('Confirmation check failed. Trying again.');
      })
      .finally(() => clearInterval(tick));
    return () => {
      cancelled = true;
      clearInterval(tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, burnHash]);

  function flip() {
    if (!source || !dest) return;
    setSourceId(dest.id);
    setDestId(source.id);
    setBalance(undefined);
    setBurnGas(null);
    setFormError('');
  }

  function pickChain(id: string) {
    if (pickerSide === 'source') {
      if (id === destId) setDestId(sourceId);
      setSourceId(id);
    } else if (pickerSide === 'dest') {
      if (id === sourceId) setSourceId(destId);
      setDestId(id);
    }
    setPickerSide(null);
    setBalance(undefined);
    setBurnGas(null);
    setFormError('');
  }

  function reviewBurn() {
    setFormError('');
    if (!source || !dest) {
      setFormError('Pick a source and a destination chain.');
      return;
    }
    if (source.id === dest.id) {
      setFormError('Source and destination must be different chains.');
      return;
    }
    if (amountRaw === null || amt <= 0) {
      setFormError('Enter a USDC amount to bridge.');
      return;
    }
    if (balance !== null && balance !== undefined && amountRaw > balance) {
      setFormError(
        `Insufficient USDC on ${source.name} — you have ${fmtNum(balanceHuman ?? 0, 2)} USDC.`,
      );
      return;
    }
    if (receiveRaw !== null && receiveRaw <= 0n) {
      setFormError('The amount is too small — fees would leave nothing to receive.');
      return;
    }
    if (speed === 'fast' && fastFeeAmount === null) {
      setFormError('The Fast fee is unavailable — switch to Standard and try again.');
      return;
    }
    if (!feeSplit) return;
    setBurnModal({
      title: 'Confirm Bridge',
      actionLabel: 'Sign & Send USDC',
      fromAddress: address,
      network: source.name,
      rows: [
        { label: 'You send', value: `${fmtNum(amt, 2)} USDC · ${source.name}` },
        { label: 'You receive', value: `${fmtNum(receiveHuman ?? 0, 2)} USDC · ${dest.name}` },
        {
          label: `Network fee on ${source.name} (est.)`,
          value: burnGas !== null ? `${fmtNum(parseFloat(burnGas.feeNative), 6)} ${burnGas.symbol}` : 'Estimated at signing',
        },
      ],
      details: [
        ...(bridgeFee.feeBps > 0
          ? [
              {
                label: 'Bridge fee',
                value: `${fmtNum(Number(ethers.formatUnits(feeSplit.feeAmount, USDC_DECIMALS)), 4)} USDC (${(bridgeFee.feeBps / 100).toFixed(2)}%)`,
              },
            ]
          : []),
        {
          label: 'Speed',
          value:
            speed === 'fast'
              ? `Fast${fastFeeAmount !== null ? ` · fee ≈ ${fmtNum(Number(ethers.formatUnits(fastFeeAmount, USDC_DECIMALS)), 4)} USDC` : ' · fee shown at signing'}`
              : 'Standard · free',
        },
        {
          label: `Network fee on ${dest.name}`,
          value: 'Paid when you collect — estimated then',
        },
        { label: 'Recipient', value: 'Your own address' },
      ],
      warning:
        'This is step 1 of 2: your USDC leaves here first, then you collect it on the destination. Keep this transaction in History until the USDC arrives.',
      explorerBase: getChain(source.id).explorerUrl,
    });
  }

  async function signBurn(password: string): Promise<SignTxResult> {
    if (!source || !dest || !feeSplit || amountRaw === null) throw new Error('No bridge to sign.');
    const signer = await getSignerForChain(password, source.id);
    await approveUsdcIfNeeded(signer, source.id, amountRaw);
    if (feeSplit.feeAmount > 0n && bridgeFee.recipient) {
      await transferUsdc(signer, source.id, bridgeFee.recipient, feeSplit.feeAmount);
    }
    const res = await burnUsdc(signer, source.id, {
      amountRaw: feeSplit.burnAmount,
      destinationDomain: dest.domain,
      mintRecipient: address,
      burnToken: source.usdcAddress,
      maxFee: fastFeeAmount ?? 0n,
      minFinalityThreshold: speed === 'fast' ? CCTP_FINALITY_FAST : CCTP_FINALITY_STANDARD,
    });
    return { hash: res.hash, blockNumber: res.blockNumber };
  }

  async function onBurnSigned(res: SignTxResult) {
    if (!source || !dest) return;
    setBurnHash(res.hash);
    setAttestation(null);
    setMintGas(null);
    setElapsed(0);
    setPollError('');
    // Record the burn in the local ledger (type 'bridge') so the
    // receipt poller tracks it, the incoming-receive check knows this
    // USDC movement was the user's own bridge, and the "Bridge sent"
    // alert fires exactly once (the poller's confirm uses the same
    // dedupe key, so it cannot double-fire).
    await recordBroadcastTx({
      hash: res.hash,
      chain: source.id,
      wallet: address,
      type: 'bridge',
      tokenSymbol: 'USDC',
      tokenAddress: source.usdcAddress,
      amount: String(amt),
      amountRaw: feeSplit ? feeSplit.burnAmount.toString() : (amountRaw?.toString() ?? '0'),
      from: address,
      to: CCTP_V2_ADDRESSES.tokenMessenger,
      timestamp: Date.now(),
    });
    void fireActivityAlert(
      buildBridgeSentAlert({
        hash: res.hash,
        amount: fmtNum(amt, 2),
        symbol: 'USDC',
        destName: dest.name,
      }),
    );
    addTx({
      id: res.hash,
      hash: res.hash,
      kind: 'other',
      token: 'USDC',
      amount: amt,
      amountRaw: amountRaw?.toString() ?? '0',
      usd: amt,
      note: `Bridged ${fmtNum(amt, 2)} USDC ${source.name} → ${dest.name}`,
      at: Date.now(),
      status: 'confirmed',
      isSpam: false,
      chainId: source.id,
      blockNumber: res.blockNumber ?? null,
    });
    await refreshBalances();
    setPhase('waiting');
  }

  function reviewMint() {
    if (!dest || !attestation || receiveHuman === null) return;
    setMintModal({
      title: 'Collect USDC',
      actionLabel: 'Sign & Collect USDC',
      fromAddress: address,
      network: dest.name,
      rows: [
        { label: 'You receive', value: `${fmtNum(receiveHuman, 2)} USDC · ${dest.name}` },
        {
          label: `Network fee on ${dest.name} (est.)`,
          value: mintGas !== null ? `${fmtNum(parseFloat(mintGas.feeNative), 6)} ${mintGas.symbol}` : 'Estimated at signing',
        },
      ],
      details: [
        { label: 'Step 1 transaction', value: shortHash(burnHash ?? '') },
        { label: 'Recipient', value: 'Your own address' },
      ],
      explorerBase: getChain(dest.id).explorerUrl,
    });
  }

  async function signMint(password: string): Promise<SignTxResult> {
    if (!dest || !attestation) throw new Error('Nothing to collect yet.');
    const signer = await getSignerForChain(password, dest.id);
    const res = await mintUsdc(signer, dest.id, attestation.message, attestation.attestation);
    return { hash: res.hash, blockNumber: res.blockNumber };
  }

  async function onMintSigned(res: SignTxResult) {
    if (!dest || receiveHuman === null) return;
    setMintHash(res.hash);
    // Record the collect leg in the local ledger (type 'bridge') so
    // it survives a refresh — until now only the in-memory row above
    // existed, and the next History refresh wiped it.
    await recordBroadcastTx({
      hash: res.hash,
      chain: dest.id,
      wallet: address,
      type: 'bridge',
      tokenSymbol: 'USDC',
      tokenAddress: dest.usdcAddress,
      amount: String(receiveHuman),
      amountRaw: receiveRaw?.toString() ?? '0',
      from: CCTP_V2_ADDRESSES.messageTransmitter,
      to: address,
      timestamp: Date.now(),
    });
    // The USDC has arrived on the destination — alert once, keyed on
    // the burn hash (the mint has its own hash, the bridge is one).
    void fireActivityAlert(
      buildBridgeReceivedAlert({
        burnHash: burnHash ?? res.hash,
        amount: fmtNum(receiveHuman, 2),
        symbol: 'USDC',
        destName: dest.name,
      }),
    );
    addTx({
      id: res.hash,
      hash: res.hash,
      kind: 'other',
      token: 'USDC',
      amount: receiveHuman,
      amountRaw: receiveRaw?.toString() ?? '0',
      usd: receiveHuman,
      note: `Received ${fmtNum(receiveHuman, 2)} USDC on ${dest.name}`,
      at: Date.now(),
      status: 'confirmed',
      isSpam: false,
      chainId: dest.id,
      blockNumber: res.blockNumber ?? null,
    });
    await refreshBalances();
    setPhase('done');
  }

  const waitMins = Math.floor(elapsed / 60);
  const waitSecs = elapsed % 60;

  // Circle wallet active: this tab is the Gateway send — the
  // Circle wallet's cross-chain send. There is no custodial LI.FI
  // bridge for it (its USDC lives on Arc and moves through the
  // unified balance). Placed after every hook above, so the hook
  // order never changes between renders.
  const isCircle = isCircleWalletKind(activeWalletKind) && circle?.activeWallet != null;
  if (isCircle) {
    return (
      <ScrollView
        style={styles.root}
        contentContainerStyle={[styles.inner, { paddingTop: 12 + insets.top, paddingBottom: 32 + insets.bottom }]}
      >
        <AppHeader />
        <View style={styles.head}>
          <Text style={styles.title}>Bridge</Text>
          <Text style={styles.sub}>Send your dollars to any chain</Text>
        </View>
        <GatewaySendCard showAddFunds />
        <Card style={styles.card}>
          <Text style={styles.cardLabel}>YOUR BALANCE</Text>
          <Text style={styles.sub}>
            Add dollars from Arc to one balance you can use on any supported chain, then send them from here.
          </Text>
          <View style={{ height: 10 }} />
          <Btn label="Manage your balance" variant="ghost" onPress={() => router.push({ pathname: '/circle', params: { section: 'gateway' } })} />
        </Card>
      </ScrollView>
    );
  }

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={insets.top}>
      <ScrollView
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.inner, { paddingTop: 12 + insets.top, paddingBottom: 32 + insets.bottom }]}
      >
        <AppHeader />
        <View style={styles.head}>
          <Text style={styles.title}>Bridge</Text>
          <Text style={styles.sub}>Move tokens between chains</Text>
        </View>
        {circleProducts.bridge ? (
        <View style={styles.modeRow}>
          <Btn
            label="USDC"
            variant={mode === 'usdc' ? 'primary' : 'ghost'}
            onPress={() => setMode('usdc')}
            style={styles.modeBtn}
          />
          <Btn
            label="Any token"
            variant={mode === 'any' ? 'primary' : 'ghost'}
            onPress={() => setMode('any')}
            style={styles.modeBtn}
          />
        </View>
        ) : null}

        {mode === 'usdc' && chains.length >= 2 ? (
          <>
            <Card style={styles.card}>
              <Text style={styles.cardLabel}>From</Text>
              <Pressable style={styles.chainBtn} onPress={() => setPickerSide('source')}>
                {source ? <BridgeChainLogos chain={source} /> : null}
                <View style={styles.chainNameWrap}>
                  <Text style={styles.chainName}>{source ? getChainDisplayName(source, availableChains) : '—'}</Text>
                  <Text style={styles.chainSub}>Native USDC</Text>
                </View>
                <ChevronDown size={16} color={COLORS.textMuted} />
              </Pressable>
              <Text style={styles.bal}>
                {balance === undefined
                  ? 'Checking USDC balance…'
                  : balanceHuman !== null
                    ? `Balance: ${fmtNum(balanceHuman, 2)} USDC`
                    : 'Balance unavailable'}
              </Text>
              <View style={styles.amountRow}>
                <TextInput
                  style={styles.amountInput}
                  keyboardType="decimal-pad"
                  placeholder="0.00"
                  placeholderTextColor="#CBD5E1"
                  value={amount}
                  onChangeText={(v) => {
                    setAmount(v);
                    setBurnGas(null);
                    setFormError('');
                  }}
                  editable={phase === 'form'}
                />
                <Pressable
                  style={styles.maxBtn}
                  onPress={() => balanceHuman !== null && setAmount(String(balanceHuman))}
                >
                  <Text style={styles.maxText}>MAX</Text>
                </Pressable>
              </View>
              <Text style={styles.tokenPrice}>USDC only — other tokens cannot be bridged.</Text>
            </Card>

            <View style={styles.flipWrap}>
              <Pressable onPress={flip} style={styles.flipBtn}>
                <ArrowDownUp size={18} color={COLORS.navy} />
              </Pressable>
            </View>

            <Card style={styles.card}>
              <Text style={styles.cardLabel}>To</Text>
              <Pressable style={styles.chainBtn} onPress={() => setPickerSide('dest')}>
                {dest ? <BridgeChainLogos chain={dest} /> : null}
                <View style={styles.chainNameWrap}>
                  <Text style={styles.chainName}>{dest ? getChainDisplayName(dest, availableChains) : '—'}</Text>
                  <Text style={styles.chainSub}>Native USDC</Text>
                </View>
                <ChevronDown size={16} color={COLORS.textMuted} />
              </Pressable>
              <Text style={styles.bal}>
                {receiveHuman !== null && amt > 0
                  ? `You receive ≈ ${fmtNum(receiveHuman, 2)} USDC`
                  : 'Enter an amount to see what you receive'}
              </Text>
            </Card>

            <Card style={styles.card}>
              <Text style={styles.cardLabel}>Speed</Text>
              <View style={styles.speedRow}>
                <Btn
                  label="Standard · Free"
                  variant={speed === 'standard' ? 'primary' : 'ghost'}
                  onPress={() => setSpeed('standard')}
                  style={styles.speedBtn}
                />
                {source?.fastAsSource ? (
                  <Btn
                    label="Fast"
                    variant={speed === 'fast' ? 'primary' : 'ghost'}
                    onPress={() => setSpeed('fast')}
                    style={styles.speedBtn}
                  />
                ) : null}
              </View>
              {speed === 'fast' && source?.fastAsSource ? (
                <Text style={styles.hint}>
                  {fastFeeAmount !== null
                    ? `Fast fee ≈ ${fmtNum(Number(ethers.formatUnits(fastFeeAmount, USDC_DECIMALS)), 4)} USDC, taken from what you receive. Live rate, checked just now.`
                    : 'Fast fee is unavailable — switch to Standard to continue.'}
                </Text>
              ) : (
                <Text style={styles.hint}>
                  Standard is free and usually takes seconds from Arc, up to about 20 minutes from Ethereum or Base.
                </Text>
              )}
            </Card>

            {/* Route summary — always visible in USDC mode, not only
                once an amount is typed: from/to chain + token, both
                amounts, the destination address, estimated time and
                the fee breakdown. Rows show '—' until the value is
                known; nothing here is a guess. */}
            <Card style={styles.card}>
              <Text style={styles.cardLabel}>Route</Text>
              <QuoteRow
                label="From"
                value={`${source ? getChainDisplayName(source, availableChains) : '—'} · USDC${amt > 0 ? ` · ${fmtNum(amt, 2)}` : ''}`}
              />
              <QuoteRow
                label="To"
                value={`${dest ? getChainDisplayName(dest, availableChains) : '—'} · USDC${receiveHuman !== null && amt > 0 ? ` · ${fmtNum(receiveHuman, 2)}` : ''}`}
              />
              <QuoteRow label="Destination" value={address ? shortAddress(address) : '—'} />
              <QuoteRow
                label="Estimated time"
                value={source ? estimateCctpTimeLabel(source.id, speed) : '—'}
              />
              {bridgeFee.feeBps > 0 ? (
                <QuoteRow label="Bridge fee" value={`${(bridgeFee.feeBps / 100).toFixed(2)}%`} />
              ) : (
                <QuoteRow label="Bridge fee" value="None" />
              )}
              {speed === 'fast' && fastFeeAmount !== null ? (
                <QuoteRow
                  label="Fast fee"
                  value={`${fmtNum(Number(ethers.formatUnits(fastFeeAmount, USDC_DECIMALS)), 4)} USDC`}
                />
              ) : null}
              <QuoteRow
                label={`Gas on ${source?.name ?? ''} (est.)`}
                value={burnGas !== null ? `${fmtNum(parseFloat(burnGas.feeNative), 6)} ${burnGas.symbol}` : 'Estimated at signing'}
              />
              <QuoteRow label={`Gas on ${dest?.name ?? ''}`} value="Paid when you collect" />
              <QuoteRow label="Value" value={amt > 0 ? fmtUsd(amt) : '—'} />
            </Card>

            {/* Live bridge progress — burn → attestation → collect.
                Shown once a burn exists or a flow is running; each
                step shows its live state (done / in progress / not
                started) with the burn hash and the waiting time. */}
            {(phase !== 'form' || burnHash) && source && dest ? (
              <Card style={styles.card}>
                <Text style={styles.cardLabel}>Bridge progress</Text>
                <BridgeStep
                  n={1}
                  title="Burn USDC"
                  sub={
                    burnHash
                      ? `Burned on ${source.name} · ${shortHash(burnHash)}`
                      : `Burn ${fmtNum(amt, 2)} USDC on ${source.name}`
                  }
                  state={burnHash ? 'done' : 'todo'}
                />
                <BridgeStep
                  n={2}
                  title="Circle confirmation"
                  sub={
                    attestation
                      ? 'Confirmed by Circle — ready to collect'
                      : phase === 'waiting'
                        ? `Waiting for Circle confirmation · ${waitMins > 0 ? `${waitMins}m ` : ''}${waitSecs}s`
                        : 'Circle confirms the burn'
                  }
                  state={attestation ? 'done' : phase === 'waiting' ? 'active' : 'todo'}
                />
                <BridgeStep
                  n={3}
                  title="Collect USDC"
                  sub={
                    phase === 'done'
                      ? `Received ${fmtNum(receiveHuman ?? 0, 2)} USDC on ${dest.name}`
                      : phase === 'ready'
                        ? `Ready to collect on ${dest.name}`
                        : `Mint ${fmtNum(receiveHuman ?? 0, 2)} USDC on ${dest.name}`
                  }
                  state={phase === 'done' ? 'done' : phase === 'ready' ? 'active' : 'todo'}
                />
              </Card>
            ) : null}

            {formError ? <Text style={styles.formError}>{formError}</Text> : null}

            {phase === 'form' ? (
              <>
                <View style={styles.spacer} />
                <Btn
                  label={amountRaw === null ? 'Enter an amount' : `Bridge ${fmtNum(amt, 2)} USDC`}
                  variant={amountRaw === null ? 'secondary' : 'primary'}
                  onPress={() => void reviewBurn()}
                  disabled={amountRaw === null}
                />
                {burnHash ? (
                  <Btn
                    label="Resume collection"
                    variant="ghost"
                    onPress={() => {
                      setElapsed(0);
                      setPhase('waiting');
                    }}
                    style={{ marginTop: 8 }}
                  />
                ) : null}
              </>
            ) : null}

            {phase === 'waiting' ? (
              <Card style={styles.card}>
                <Text style={styles.waitTitle}>Waiting for confirmation…</Text>
                <Text style={styles.hint}>
                  Sent {fmtNum(amt, 2)} USDC from {source?.name ?? ''}. Confirmation usually takes seconds
                  from Arc and up to about 20 minutes from Ethereum or Base — this page keeps checking.
                </Text>
                <Text style={styles.waitTime}>
                  {waitMins > 0 ? `${waitMins}m ` : ''}{waitSecs}s
                </Text>
                {pollError ? <Text style={styles.formError}>{pollError}</Text> : null}
                <Btn label="Stop checking" variant="ghost" onPress={() => setPhase('form')} style={{ marginTop: 12 }} />
              </Card>
            ) : null}

            {phase === 'ready' ? (
              <Card style={styles.card}>
                <Text style={styles.waitTitle}>Ready to collect</Text>
                <Text style={styles.hint}>
                  Your USDC is ready to collect. {fmtNum(receiveHuman ?? 0, 2)} USDC is waiting for you on{' '}
                  {dest?.name ?? ''} — collect it now (destination gas applies).
                </Text>
                <View style={styles.spacer} />
                <Btn label={`Collect ${fmtNum(receiveHuman ?? 0, 2)} USDC on ${dest?.name ?? ''}`} onPress={() => void reviewMint()} />
              </Card>
            ) : null}

            {phase === 'done' ? (
              <Card style={styles.card}>
                <Text style={styles.waitTitle}>USDC received</Text>
                <Text style={styles.hint}>
                  {fmtNum(receiveHuman ?? 0, 2)} USDC arrived on {dest?.name ?? ''}. Both steps are
                  recorded in History.
                </Text>
                <View style={styles.spacer} />
                <Btn label="Done" onPress={() => router.push('/(tabs)')} />
              </Card>
            ) : null}

            {/* Recent bridge transfers — recorded history only (the
                local ledger's 'bridge' records: the burn leg and the
                collect leg). An empty ledger shows no section at all. */}
            {recentBridges.length > 0 ? (
              <Card style={styles.card}>
                <Text style={styles.cardLabel}>Recent bridge transfers</Text>
                {recentBridges.map((tx) => {
                  const leg = bridgeLegKind(tx);
                  const chainName = getChainDisplayName(getChain(tx.chain), availableChains);
                  const statusLabel =
                    tx.status === 'pending'
                      ? 'Pending'
                      : tx.status === 'confirmed'
                        ? 'Confirmed'
                        : tx.status === 'failed'
                          ? 'Failed'
                          : 'Unknown';
                  return (
                    <View key={tx.hash} style={styles.recentRow}>
                      <View style={styles.recentMid}>
                        <Text style={styles.recentTitle}>
                          {leg === 'received' ? 'Bridge received' : leg === 'sent' ? 'Bridge sent' : 'Bridge'} ·{' '}
                          {fmtNum(parseFloat(tx.amount) || 0, 2)} USDC
                        </Text>
                        <Text style={styles.recentSub}>
                          {leg === 'received'
                            ? `Received on ${chainName}`
                            : leg === 'sent'
                              ? `Sent from ${chainName}`
                              : chainName}
                          {' · '}
                          {new Date(tx.timestamp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                          {' · '}
                          {statusLabel}
                        </Text>
                      </View>
                      <Text style={styles.recentHash}>{shortHash(tx.hash)}</Text>
                    </View>
                  );
                })}
                <Btn
                  label="View all in History"
                  variant="ghost"
                  onPress={() => router.push('/(tabs)/history')}
                  style={{ marginTop: 8 }}
                />
              </Card>
            ) : null}
          </>
        ) : (
          <NormalBridgeForm />
        )}

        <BottomSheet visible={pickerSide !== null} onClose={() => setPickerSide(null)} title={pickerSide === 'source' ? 'Bridge from' : 'Bridge to'}>
          {chains.map((c) => {
            const disabled = pickerSide === 'source' ? c.id === destId : c.id === sourceId;
            return (
              <Pressable
                key={c.id}
                style={[styles.pickRow, disabled && styles.pickRowDisabled]}
                onPress={() => {
                  if (!disabled) pickChain(c.id);
                }}
              >
                <BridgeChainLogos chain={c} size={36} />
                <View style={styles.pickMid}>
                  <Text style={styles.pickName}>{getChainDisplayName(c, availableChains)}</Text>
                  <Text style={styles.pickSub}>Native USDC</Text>
                </View>
              </Pressable>
            );
          })}
        </BottomSheet>

        <SignTransactionModal
          visible={burnModal !== null}
          request={burnModal}
          biometricsEnabled={settings.biometrics}
          onClose={() => setBurnModal(null)}
          onSign={signBurn}
          onSigned={(res) => void onBurnSigned(res)}
        />
        <SignTransactionModal
          visible={mintModal !== null}
          request={mintModal}
          biometricsEnabled={settings.biometrics}
          onClose={() => setMintModal(null)}
          onSign={signMint}
          onSigned={(res) => void onMintSigned(res)}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

type LifiPhase = 'form' | 'sent' | 'done' | 'failed';

function formatDuration(seconds: number | null): string {
  if (seconds === null) return 'A few minutes';
  if (seconds < 60) return 'Under a minute';
  const mins = Math.ceil(seconds / 60);
  return mins === 1 ? 'About 1 minute' : `About ${mins} minutes`;
}

/** The normal bridge: any supported token between any two chains the
 *  wallet serves, including BNB. One signing — a live quote, an
 *  approval only when needed, then the transfer is tracked until it
 *  lands. When the chosen pair has no route, the closest working
 *  alternative is offered as a button instead of a dead end. */
function NormalBridgeForm() {
  const { availableChains, chain, address, settings, addTx, refreshBalances } = useApp();
  const lifiChains = useMemo(() => supportedNormalBridgeChains(availableChains), [availableChains]);
  const defaultSrc = lifiChains.some((c) => c.id === chain.id)
    ? chain.id
    : (lifiChains[0]?.id ?? '');
  const [srcId, setSrcId] = useState(defaultSrc);
  const [dstId, setDstId] = useState(lifiChains.find((c) => c.id !== defaultSrc)?.id ?? '');
  const [fromAddr, setFromAddr] = useState('');
  const [toAddr, setToAddr] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [picker, setPicker] = useState<'srcChain' | 'dstChain' | 'fromToken' | 'toToken' | null>(null);
  const [imported, setImported] = useState<ImportedToken[]>([]);

  // undefined = still checking, null = unavailable.
  const [balance, setBalance] = useState<bigint | null | undefined>(undefined);
  const [quote, setQuote] = useState<LifiQuote | null>(null);
  const [quoteBusy, setQuoteBusy] = useState(false);
  const [quoteError, setQuoteError] = useState('');
  const [fallback, setFallback] = useState<{ quote: LifiQuote; label: string } | null>(null);
  const [fallbackBusy, setFallbackBusy] = useState(false);
  const [formError, setFormError] = useState('');

  const [phase, setPhase] = useState<LifiPhase>('form');
  const [txHash, setTxHash] = useState<string | null>(null);
  const [statusInfo, setStatusInfo] = useState<BridgeStatusResult | null>(null);
  const [pollError, setPollError] = useState('');
  const [pollNonce, setPollNonce] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [modal, setModal] = useState<SignTxRequest | null>(null);

  const srcChain = lifiChains.find((c) => c.id === srcId);
  const dstChain = lifiChains.find((c) => c.id === dstId);
  const srcName = srcChain ? getChainDisplayName(srcChain, availableChains) : '';
  const dstName = dstChain ? getChainDisplayName(dstChain, availableChains) : '';
  const fromTokens = useMemo(
    () => (srcChain ? bridgeTokensForChain(srcChain, imported) : []),
    [srcChain, imported],
  );
  const toTokens = useMemo(
    () => (dstChain ? bridgeTokensForChain(dstChain, imported) : []),
    [dstChain, imported],
  );
  const fromToken: BridgeToken | undefined =
    fromTokens.find((t) => t.address === fromAddr) ?? fromTokens[0];
  const toToken: BridgeToken | undefined =
    (toAddr !== null ? toTokens.find((t) => t.address === toAddr) : undefined) ??
    toTokens.find((t) => t.symbol === fromToken?.symbol) ??
    toTokens.find((t) => t.symbol === 'USDT') ??
    toTokens[0];
  const amt = parseFloat(amount) || 0;
  const amountRaw: bigint | null = useMemo(() => {
    if (amt <= 0 || !fromToken) return null;
    try {
      return ethers.parseUnits(amount, fromToken.decimals);
    } catch {
      return null;
    }
  }, [amt, amount, fromToken]);
  const balanceHuman: number | null =
    balance !== null && balance !== undefined && fromToken
      ? Number(ethers.formatUnits(balance, fromToken.decimals))
      : null;
  const receiveHuman: number | null =
    quote && toToken ? Number(ethers.formatUnits(quote.toAmountRaw, toToken.decimals)) : null;
  const minReceiveHuman: number | null =
    quote && toToken ? Number(ethers.formatUnits(quote.toAmountMinRaw, toToken.decimals)) : null;

  // --- Imported tokens (ride along so any held token can be bridged) ---
  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    void loadImportedTokens(address)
      .then((list) => {
        if (!cancelled) setImported(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [address]);

  // --- Source token balance ----------------------------------------------
  useEffect(() => {
    if (!fromToken || !address) return;
    let cancelled = false;
    setBalance(undefined);
    void getBridgeTokenBalance(fromToken.chainId, fromToken, address).then((b) => {
      if (!cancelled) setBalance(b);
    });
    return () => {
      cancelled = true;
    };
  }, [fromToken, address]);

  // --- Live quote (debounced) + closest alternative when no route ------
  useEffect(() => {
    if (phase !== 'form' || modal !== null) return;
    if (!fromToken || !toToken || !srcChain || !dstChain || amountRaw === null) {
      setQuote(null);
      setQuoteError('');
      setFallback(null);
      return;
    }
    if (srcChain.id === dstChain.id) {
      setQuote(null);
      setQuoteError('');
      setFallback(null);
      return;
    }
    let cancelled = false;
    setQuoteBusy(true);
    setQuoteError('');
    setFallback(null);
    const t = setTimeout(() => {
      void (async () => {
        const args = {
          fromChainId: srcChain.id,
          toChainId: dstChain.id,
          fromToken,
          toToken,
          fromAmountRaw: amountRaw,
          fromAddress: address,
        };
        try {
          const q = await getBridgeQuote(args);
          if (cancelled) return;
          setQuote(q);
          setQuoteError('');
          setQuoteBusy(false);
        } catch (e) {
          if (cancelled) return;
          setQuote(null);
          setQuoteError(
            e instanceof Error ? e.message : 'No route is available for this transfer right now.',
          );
          setQuoteBusy(false);
          setFallbackBusy(true);
          try {
            const fb = await findFallbackQuote(args);
            if (!cancelled) setFallback(fb);
          } catch {
            // No alternative either — the UI says so honestly below.
          } finally {
            if (!cancelled) setFallbackBusy(false);
          }
        }
      })();
    }, 600);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromToken, toToken, srcChain?.id, dstChain?.id, amountRaw, phase, modal]);

  // --- Status polling after sending --------------------------------------
  useEffect(() => {
    if (phase !== 'sent' || !txHash || !quote) return;
    let cancelled = false;
    const tick = setInterval(() => setElapsed((e) => e + 1), 1000);
    void pollBridgeStatus({
      txHash,
      bridge: quote.tool,
      fromChainId: quote.fromChainId,
      toChainId: quote.toChainId,
    })
      .then((s) => {
        if (cancelled) return;
        setStatusInfo(s);
        if (s.status === 'DONE' && (s.substatus === 'COMPLETED' || s.substatus === 'PARTIAL')) {
          const received =
            s.receivingAmountRaw !== null && toToken
              ? Number(ethers.formatUnits(s.receivingAmountRaw, toToken.decimals))
              : null;
          if (received !== null && dstChain && toToken) {
            void fireActivityAlert(
              buildBridgeReceivedAlert({
                burnHash: txHash,
                amount: fmtNum(received, 4),
                symbol: toToken.symbol,
                destName: dstName,
              }),
            );
            addTx({
              id: `${txHash}-recv`,
              hash: s.receivingTxHash ?? txHash,
              kind: 'other',
              token: toToken.symbol,
              amount: received,
              amountRaw: s.receivingAmountRaw?.toString() ?? '0',
              usd: 0,
              note: `Received ${fmtNum(received, 4)} ${toToken.symbol} on ${dstName}`,
              at: Date.now(),
              status: 'confirmed',
              isSpam: false,
              chainId: dstChain.id,
              blockNumber: null,
            });
          }
          void refreshBalances();
          setPhase('done');
        } else {
          // DONE + REFUNDED, or FAILED: the transfer did not land.
          setPhase('failed');
        }
      })
      .catch((e) => {
        if (cancelled) return;
        setPollError(
          e instanceof Error
            ? e.message
            : 'Could not check whether your transfer arrived. Try again.',
        );
      })
      .finally(() => clearInterval(tick));
    return () => {
      cancelled = true;
      clearInterval(tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, txHash, pollNonce]);

  function resetQuote() {
    setQuote(null);
    setQuoteError('');
    setFallback(null);
    setFormError('');
  }

  function flipLifi() {
    if (!srcChain || !dstChain) return;
    setSrcId(dstChain.id);
    setDstId(srcChain.id);
    setFromAddr('');
    setToAddr(null);
    resetQuote();
  }

  function pickLifiChain(id: string) {
    if (picker === 'srcChain') {
      if (id === dstId) setDstId(srcId);
      setSrcId(id);
    } else if (picker === 'dstChain') {
      if (id === srcId) setSrcId(dstId);
      setDstId(id);
    }
    setPicker(null);
    setFromAddr('');
    setToAddr(null);
    resetQuote();
  }

  function pickLifiToken(addr: string) {
    if (picker === 'fromToken') setFromAddr(addr);
    else if (picker === 'toToken') setToAddr(addr);
    setPicker(null);
    resetQuote();
  }

  function applyFallback() {
    if (!fallback) return;
    const fb = fallback.quote;
    setSrcId(fb.fromToken.chainId);
    setDstId(fb.toToken.chainId);
    setFromAddr(fb.fromToken.address);
    setToAddr(fb.toToken.address);
    setQuote(fb);
    setFallback(null);
    setQuoteError('');
    setFormError('');
  }

  async function reviewBridge() {
    setFormError('');
    if (!srcChain || !dstChain || !fromToken || !toToken) {
      setFormError('Pick a source, a destination and a token.');
      return;
    }
    if (srcChain.id === dstChain.id) {
      setFormError('Source and destination must be different chains.');
      return;
    }
    if (amountRaw === null || amt <= 0) {
      setFormError(`Enter an amount of ${fromToken.symbol} to bridge.`);
      return;
    }
    if (balance !== null && balance !== undefined && amountRaw > balance) {
      setFormError(
        `Insufficient ${fromToken.symbol} on ${srcName} — you have ${fmtNum(balanceHuman ?? 0, 4)} ${fromToken.symbol}.`,
      );
      return;
    }
    // A quote older than 45s is re-fetched before signing, so the
    // review always shows a live minimum-receive.
    let q = quote;
    if (!q || Date.now() - q.quotedAt > 45_000) {
      try {
        q = await getBridgeQuote({
          fromChainId: srcChain.id,
          toChainId: dstChain.id,
          fromToken,
          toToken,
          fromAmountRaw: amountRaw,
          fromAddress: address,
        });
        setQuote(q);
      } catch {
        setFormError('The quote expired — try again.');
        return;
      }
    }
    setModal({
      title: 'Confirm Bridge',
      actionLabel: `Sign & Send ${fromToken.symbol}`,
      fromAddress: address,
      network: srcName,
      rows: [
        { label: 'You send', value: `${fmtNum(amt, 4)} ${fromToken.symbol} · ${srcName}` },
        {
          label: 'You receive',
          value: `≈ ${fmtNum(Number(ethers.formatUnits(q.toAmountRaw, toToken.decimals)), 4)} ${toToken.symbol} · ${dstName}`,
        },
        {
          label: 'Network fee (est.)',
          value:
            q.gasCost?.amountUsd != null
              ? `≈ $${q.gasCost.amountUsd.toFixed(2)}`
              : 'Estimated at signing',
        },
      ],
      details: [
        {
          label: 'Minimum received',
          value: `${fmtNum(Number(ethers.formatUnits(q.toAmountMinRaw, toToken.decimals)), 4)} ${toToken.symbol}`,
        },
        { label: 'Estimated time', value: formatDuration(q.executionDurationSeconds) },
        ...(q.toolName ? [{ label: 'Route', value: q.toolName }] : []),
        { label: 'Recipient', value: 'Your own address' },
      ],
      warning:
        'This sends your tokens to another chain. Check the amounts above — once sent, the transfer cannot be undone.',
      explorerBase: srcChain.explorerUrl,
    });
  }

  async function signBridge(password: string): Promise<SignTxResult> {
    if (!quote || !fromToken) throw new Error('No bridge to sign.');
    const signer = await getSignerForChain(password, quote.fromToken.chainId);
    const res = await executeBridge(signer, quote, {
      fromSymbol: fromToken.symbol,
      amountInHuman: amount,
    });
    return { hash: res.hash, blockNumber: res.blockNumber };
  }

  async function onBridgeSigned(res: SignTxResult) {
    if (!quote || !fromToken || !toToken || !srcChain || !dstChain) return;
    setTxHash(res.hash);
    setStatusInfo(null);
    setPollError('');
    setElapsed(0);
    setPollNonce((n) => n + 1);
    void fireActivityAlert(
      buildBridgeSentAlert({
        hash: res.hash,
        amount: fmtNum(amt, 4),
        symbol: fromToken.symbol,
        destName: dstName,
      }),
    );
    addTx({
      id: res.hash,
      hash: res.hash,
      kind: 'other',
      token: fromToken.symbol,
      amount: amt,
      amountRaw: amountRaw?.toString() ?? '0',
      usd: 0,
      note: `Bridged ${fmtNum(amt, 4)} ${fromToken.symbol} ${srcName} → ${dstName}`,
      at: Date.now(),
      status: 'confirmed',
      isSpam: false,
      chainId: srcChain.id,
      blockNumber: res.blockNumber ?? null,
    });
    await refreshBalances();
    setPhase('sent');
  }

  const waitMins = Math.floor(elapsed / 60);
  const waitSecs = elapsed % 60;
  const pickerTitle =
    picker === 'srcChain'
      ? 'Bridge from'
      : picker === 'dstChain'
        ? 'Bridge to'
        : picker === 'fromToken'
          ? 'Send'
          : 'Receive';

  return (
    <>
      <Card style={styles.card}>
        <Text style={styles.cardLabel}>From</Text>
        <Pressable style={styles.chainBtn} onPress={() => setPicker('srcChain')}>
          {srcChain ? (
            <TokenLogo
              chainId={srcChain.id}
              address=""
              symbol={srcChain.nativeSymbol}
              size={44}
              fallbackTone="light"
            />
          ) : null}
          <View style={styles.chainNameWrap}>
            <Text style={styles.chainName}>{srcName || '—'}</Text>
            <Text style={styles.chainSub}>{fromToken?.symbol ?? ''}</Text>
          </View>
          <ChevronDown size={16} color={COLORS.textMuted} />
        </Pressable>
        <Pressable style={styles.chainBtn} onPress={() => setPicker('fromToken')}>
          {fromToken && srcChain ? (
            <TokenLogo
              chainId={srcChain.id}
              address={fromToken.address}
              symbol={fromToken.symbol}
              size={36}
              fallbackTone="light"
            />
          ) : null}
          <View style={styles.chainNameWrap}>
            <Text style={styles.chainName}>{fromToken?.symbol ?? '—'}</Text>
            <Text style={styles.chainSub}>{fromToken?.name ?? ''}</Text>
          </View>
          <ChevronDown size={16} color={COLORS.textMuted} />
        </Pressable>
        <Text style={styles.bal}>
          {balance === undefined
            ? 'Checking balance…'
            : balanceHuman !== null && fromToken
              ? `Balance: ${fmtNum(balanceHuman, 4)} ${fromToken.symbol}`
              : 'Balance unavailable'}
        </Text>
        <View style={styles.amountRow}>
          <TextInput
            style={styles.amountInput}
            keyboardType="decimal-pad"
            placeholder="0.00"
            placeholderTextColor="#CBD5E1"
            value={amount}
            onChangeText={(v) => {
              setAmount(v);
              setFormError('');
            }}
            editable={phase === 'form'}
          />
          <Pressable
            style={styles.maxBtn}
            onPress={() => balanceHuman !== null && setAmount(String(balanceHuman))}
          >
            <Text style={styles.maxText}>MAX</Text>
          </Pressable>
        </View>
      </Card>

      <View style={styles.flipWrap}>
        <Pressable onPress={flipLifi} style={styles.flipBtn}>
          <ArrowDownUp size={18} color={COLORS.navy} />
        </Pressable>
      </View>

      <Card style={styles.card}>
        <Text style={styles.cardLabel}>To</Text>
        <Pressable style={styles.chainBtn} onPress={() => setPicker('dstChain')}>
          {dstChain ? (
            <TokenLogo
              chainId={dstChain.id}
              address=""
              symbol={dstChain.nativeSymbol}
              size={44}
              fallbackTone="light"
            />
          ) : null}
          <View style={styles.chainNameWrap}>
            <Text style={styles.chainName}>{dstName || '—'}</Text>
            <Text style={styles.chainSub}>{toToken?.symbol ?? ''}</Text>
          </View>
          <ChevronDown size={16} color={COLORS.textMuted} />
        </Pressable>
        <Pressable style={styles.chainBtn} onPress={() => setPicker('toToken')}>
          {toToken && dstChain ? (
            <TokenLogo
              chainId={dstChain.id}
              address={toToken.address}
              symbol={toToken.symbol}
              size={36}
              fallbackTone="light"
            />
          ) : null}
          <View style={styles.chainNameWrap}>
            <Text style={styles.chainName}>{toToken?.symbol ?? '—'}</Text>
            <Text style={styles.chainSub}>{toToken?.name ?? ''}</Text>
          </View>
          <ChevronDown size={16} color={COLORS.textMuted} />
        </Pressable>
        <Text style={styles.bal}>
          {quoteBusy
            ? 'Checking the best route…'
            : receiveHuman !== null && amt > 0 && toToken
              ? `You receive ≈ ${fmtNum(receiveHuman, 4)} ${toToken.symbol}`
              : amt > 0
                ? 'Enter an amount to see what you receive'
                : 'Enter an amount to see what you receive'}
        </Text>
      </Card>

      {quote && toToken ? (
        <Card style={styles.card}>
          <QuoteRow label="You send" value={`${fmtNum(amt, 4)} ${fromToken?.symbol ?? ''} · ${srcName}`} />
          <QuoteRow
            label="You receive"
            value={`≈ ${fmtNum(receiveHuman ?? 0, 4)} ${toToken.symbol} · ${dstName}`}
          />
          <QuoteRow
            label="Minimum received"
            value={`${fmtNum(minReceiveHuman ?? 0, 4)} ${toToken.symbol}`}
          />
          <QuoteRow
            label="Network fee (est.)"
            value={
              quote.gasCost?.amountUsd != null
                ? `≈ $${quote.gasCost.amountUsd.toFixed(2)}`
                : 'Estimated at signing'
            }
          />
          {quote.feeUsd > 0 ? (
            <QuoteRow label="Bridge fee" value={`≈ $${quote.feeUsd.toFixed(2)}`} />
          ) : (
            <QuoteRow label="Bridge fee" value="None" />
          )}
          <QuoteRow label="Estimated time" value={formatDuration(quote.executionDurationSeconds)} />
        </Card>
      ) : null}

      {quoteError && !quoteBusy && phase === 'form' ? (
        <Card style={styles.card}>
          <Text style={styles.waitTitle}>No route for this transfer</Text>
          <Text style={styles.hint}>{quoteError}</Text>
          {fallbackBusy ? (
            <Text style={styles.hint}>Checking the closest alternative…</Text>
          ) : fallback ? (
            <>
              <Text style={styles.hint}>This route works instead:</Text>
              <View style={styles.spacer} />
              <Btn label={fallback.label} onPress={() => void applyFallback()} />
            </>
          ) : (
            <Text style={styles.hint}>
              Try a different token or destination — USDT moves between every chain.
            </Text>
          )}
        </Card>
      ) : null}

      {formError ? <Text style={styles.formError}>{formError}</Text> : null}

      {phase === 'form' ? (
        <>
          <View style={styles.spacer} />
          <Btn
            label={
              quoteBusy
                ? 'Checking…'
                : amountRaw === null
                  ? 'Enter an amount'
                  : `Bridge ${fmtNum(amt, 4)} ${fromToken?.symbol ?? ''}`
            }
            variant={amountRaw === null || quoteBusy ? 'secondary' : 'primary'}
            onPress={() => void reviewBridge()}
            disabled={amountRaw === null || quoteBusy}
          />
        </>
      ) : null}

      {phase === 'sent' ? (
        <Card style={styles.card}>
          <Text style={styles.waitTitle}>Transfer on its way…</Text>
          <Text style={styles.hint}>
            Sent {fmtNum(amt, 4)} {fromToken?.symbol ?? ''} from {srcName}. This page keeps
            checking until it lands on {dstName}.
          </Text>
          <Text style={styles.waitTime}>
            {waitMins > 0 ? `${waitMins}m ` : ''}{waitSecs}s
          </Text>
          {pollError ? <Text style={styles.formError}>{pollError}</Text> : null}
          <Btn label="Stop checking" variant="ghost" onPress={() => setPhase('form')} style={{ marginTop: 12 }} />
        </Card>
      ) : null}

      {phase === 'done' ? (
        <Card style={styles.card}>
          <Text style={styles.waitTitle}>Received on {dstName}</Text>
          <Text style={styles.hint}>
            {statusInfo?.receivingAmountRaw !== null && statusInfo?.receivingAmountRaw !== undefined && toToken
              ? `${fmtNum(Number(ethers.formatUnits(statusInfo.receivingAmountRaw, toToken.decimals)), 4)} ${toToken.symbol} arrived on ${dstName}.`
              : `Your transfer arrived on ${dstName}.`}{' '}
            The transfer is recorded in History.
          </Text>
          <View style={styles.spacer} />
          <Btn label="Done" onPress={() => router.push('/(tabs)')} />
        </Card>
      ) : null}

      {phase === 'failed' ? (
        <Card style={styles.card}>
          <Text style={styles.waitTitle}>The transfer did not complete</Text>
          <Text style={styles.hint}>
            {statusInfo?.substatus === 'REFUNDED'
              ? `Your tokens were returned to you on ${srcName}. Nothing was lost.`
              : 'The transfer did not land. Check the transaction in History.'}
          </Text>
          <View style={styles.spacer} />
          <Btn
            label="Check again"
            onPress={() => {
              setPollError('');
              setElapsed(0);
              setPollNonce((n) => n + 1);
              setPhase('sent');
            }}
            style={{ marginTop: 8 }}
          />
          <Btn label="Back" variant="ghost" onPress={() => setPhase('form')} style={{ marginTop: 8 }} />
        </Card>
      ) : null}

      <BottomSheet visible={picker !== null} onClose={() => setPicker(null)} title={pickerTitle}>
        {picker === 'srcChain' || picker === 'dstChain'
          ? lifiChains.map((c) => {
              const disabled = picker === 'srcChain' ? c.id === dstId : c.id === srcId;
              return (
                <Pressable
                  key={c.id}
                  style={[styles.pickRow, disabled && styles.pickRowDisabled]}
                  onPress={() => {
                    if (!disabled) pickLifiChain(c.id);
                  }}
                >
                  <TokenLogo chainId={c.id} address="" symbol={c.nativeSymbol} size={36} fallbackTone="light" logoUrl={trustWalletNativeLogoUrl(c.id) ?? undefined} />
                  <View style={styles.pickMid}>
                    <Text style={styles.pickName}>{getChainDisplayName(c, availableChains)}</Text>
                    <Text style={styles.pickSub}>Any token</Text>
                  </View>
                </Pressable>
              );
            })
          : null}
        {picker === 'fromToken'
          ? fromTokens.map((t) => (
              <Pressable
                key={t.address || 'native'}
                style={styles.pickRow}
                onPress={() => pickLifiToken(t.address)}
              >
                {srcChain ? (
                  <TokenLogo chainId={srcChain.id} address={t.address} symbol={t.symbol} size={36} fallbackTone="light" />
                ) : null}
                <View style={styles.pickMid}>
                  <Text style={styles.pickName}>{t.symbol}</Text>
                  <Text style={styles.pickSub}>{t.name}</Text>
                </View>
              </Pressable>
            ))
          : null}
        {picker === 'toToken'
          ? toTokens.map((t) => (
              <Pressable
                key={t.address || 'native'}
                style={styles.pickRow}
                onPress={() => pickLifiToken(t.address)}
              >
                {dstChain ? (
                  <TokenLogo chainId={dstChain.id} address={t.address} symbol={t.symbol} size={36} fallbackTone="light" />
                ) : null}
                <View style={styles.pickMid}>
                  <Text style={styles.pickName}>{t.symbol}</Text>
                  <Text style={styles.pickSub}>{t.name}</Text>
                </View>
              </Pressable>
            ))
          : null}
      </BottomSheet>

      <SignTransactionModal
        visible={modal !== null}
        request={modal}
        biometricsEnabled={settings.biometrics}
        onClose={() => setModal(null)}
        onSign={signBridge}
        onSigned={(res) => void onBridgeSigned(res)}
      />
    </>
  );
}

function QuoteRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.qRow}>
      <Text style={styles.qLabel}>{label}</Text>
      <Text style={styles.qValue} numberOfLines={1}>{value}</Text>
    </View>
  );
}

/** One step of the CCTP burn → attestation → collect flow. 'done' is
 *  mint green with a check, 'active' is navy, 'todo' is muted — the
 *  state comes from the live flow (burn hash / attestation / phase),
 *  never from a guess. */
function BridgeStep({
  n,
  title,
  sub,
  state,
}: {
  n: number;
  title: string;
  sub: string;
  state: 'done' | 'active' | 'todo';
}) {
  return (
    <View style={styles.stepRow}>
      <View
        style={[
          styles.stepDot,
          state === 'done' && styles.stepDotDone,
          state === 'active' && styles.stepDotActive,
        ]}
      >
        <Text style={[styles.stepDotText, state !== 'todo' && styles.stepDotTextOn]}>
          {state === 'done' ? '✓' : n}
        </Text>
      </View>
      <View style={styles.stepMid}>
        <Text style={[styles.stepTitle, state === 'todo' && styles.stepTitleTodo]}>{title}</Text>
        <Text style={styles.stepSub}>{sub}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  amountInput: { flex: 1, fontSize: 20, fontWeight: '800', minWidth: 0, textAlign: 'right' },
  amountRow: { alignItems: 'center', flexDirection: 'row', gap: 8, marginTop: 10 },
  bal: { color: COLORS.textMuted, fontSize: 12, marginTop: 8 },
  card: { marginTop: 12, padding: 12 },
  cardLabel: { color: COLORS.textMuted, fontSize: 12, fontWeight: '700' },
  chainBtn: { alignItems: 'center', flexDirection: 'row', gap: 10, marginTop: 8 },
  chainName: { color: COLORS.text, fontSize: 16, fontWeight: '800' },
  chainNameWrap: { flex: 1, minWidth: 0 },
  chainSub: { color: COLORS.textMuted, fontSize: 11, marginTop: 1 },
  logoStack: { position: 'relative' },
  logoBadge: {
    alignItems: 'center',
    backgroundColor: '#fff',
    borderColor: '#fff',
    borderWidth: 2,
    bottom: -2,
    justifyContent: 'center',
    position: 'absolute',
    right: -2,
  },
  flipBtn: {
    alignItems: 'center',
    backgroundColor: COLORS.bg,
    borderColor: COLORS.border,
    borderRadius: 999,
    borderWidth: 1,
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
  flipWrap: { alignItems: 'center', marginVertical: -8, zIndex: 1 },
  formError: { color: COLORS.text, fontSize: 12, fontWeight: '700', lineHeight: 17, marginTop: 8 },
  head: { alignItems: 'center', marginTop: 4 },
  title: { color: COLORS.text, fontSize: 18, fontWeight: '800' },
  sub: { color: COLORS.textMuted, fontSize: 12, marginTop: 2 },
  hint: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, marginTop: 8 },
  inner: { padding: 12 },
  maxBtn: { backgroundColor: COLORS.navy, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4 },
  maxText: { color: '#fff', fontSize: 11, fontWeight: '800' },
  modeBtn: { flex: 1, minHeight: 36 },
  modeRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  pickMid: { flex: 1, minWidth: 0 },
  pickName: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  pickRow: { alignItems: 'center', borderBottomColor: COLORS.border, borderBottomWidth: 1, flexDirection: 'row', gap: 10, paddingVertical: 10 },
  pickRowDisabled: { opacity: 0.4 },
  pickSub: { color: COLORS.textMuted, fontSize: 12, marginTop: 2 },
  qLabel: { color: COLORS.textMuted, flexShrink: 0, fontSize: 12, marginRight: 8 },
  qRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 },
  qValue: { color: COLORS.text, flex: 1, flexShrink: 1, fontSize: 12, fontWeight: '700', textAlign: 'right' },
  recentHash: { color: COLORS.textMuted, fontSize: 11 },
  recentMid: { flex: 1, minWidth: 0 },
  recentRow: {
    alignItems: 'center',
    borderBottomColor: COLORS.border,
    borderBottomWidth: 1,
    flexDirection: 'row',
    gap: 10,
    paddingVertical: 10,
  },
  recentSub: { color: COLORS.textMuted, fontSize: 12, marginTop: 2 },
  recentTitle: { color: COLORS.text, fontSize: 13, fontWeight: '700' },
  root: { backgroundColor: COLORS.bg, flex: 1 },
  spacer: { flex: 1, minHeight: 24 },
  speedBtn: { flex: 1, minHeight: 36 },
  speedRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  stepDot: {
    alignItems: 'center',
    backgroundColor: COLORS.bgMuted,
    borderColor: COLORS.border,
    borderRadius: 999,
    borderWidth: 1,
    height: 22,
    justifyContent: 'center',
    width: 22,
  },
  stepDotActive: { backgroundColor: COLORS.navy, borderColor: COLORS.navy },
  stepDotDone: { backgroundColor: COLORS.mintDark, borderColor: COLORS.mintDark },
  stepDotText: { color: COLORS.textMuted, fontSize: 11, fontWeight: '800' },
  stepDotTextOn: { color: '#fff' },
  stepMid: { flex: 1, minWidth: 0 },
  stepRow: { alignItems: 'center', flexDirection: 'row', gap: 10, marginTop: 10 },
  stepSub: { color: COLORS.textMuted, fontSize: 12, marginTop: 1 },
  stepTitle: { color: COLORS.text, fontSize: 13, fontWeight: '700' },
  stepTitleTodo: { color: COLORS.textMuted },
  tokenPrice: { color: COLORS.textMuted, fontSize: 11, marginTop: 8 },
  waitTime: { color: COLORS.text, fontSize: 18, fontWeight: '800', marginTop: 8 },
  waitTitle: { color: COLORS.text, fontSize: 16, fontWeight: '800' },
});
