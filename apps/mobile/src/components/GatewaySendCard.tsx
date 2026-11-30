/**
 * Gateway "Use your dollars anywhere" — send the unified USDC
 * balance to any supported chain (Arc, Ethereum, Base, Polygon,
 * Arbitrum). The user approves it with their Circle PIN, and the
 * dollars arrive in their wallet on that chain.
 *
 * Shared by the Circle manage screen (/circle) and the Bridge tab
 * when the Circle wallet is active — the Bridge tab's Circle
 * branch is this card, because the Gateway send IS the Circle
 * wallet's cross-chain send (there is no custodial LI.FI bridge
 * for it). Self-contained: it reads the Circle provider directly
 * and owns its own form state.
 *
 * Props: showAddFunds adds an "Add from Arc" link to the Gateway
 * deposit section of /circle — used by the Bridge tab, where the
 * deposit card is not on screen. /circle itself omits it (the
 * deposit card sits directly above).
 */
import { useState } from 'react';
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { router } from 'expo-router';
import { COLORS } from '../theme';
import { useCircleWallet } from '../store/CircleWalletContext';
import { GATEWAY_CHAINS } from '../lib/gateway';
import { fmtNum } from '../lib/format';
import { Btn, Card } from './ui';

export function GatewaySendCard({ showAddFunds }: { showAddFunds?: boolean }) {
  const circle = useCircleWallet();
  const [gwSendAmount, setGwSendAmount] = useState('');
  const [gwDest, setGwDest] = useState('ethereum');
  const [gwError, setGwError] = useState('');
  const [gwDone, setGwDone] = useState('');
  const [gwNote, setGwNote] = useState('');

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

  const available = circle.unifiedBalance ? parseFloat(circle.unifiedBalance.available) : 0;

  return (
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
        <Text style={styles.hint}>Available to use: {fmtNum(available)} USDC</Text>
      ) : null}
      <Text style={styles.hint}>No fee — sending from Arc is free.</Text>
      {showAddFunds && available <= 0 ? (
        <View>
          <View style={styles.gap} />
          <Btn
            label="Add from Arc"
            variant="ghost"
            onPress={() => router.push({ pathname: '/circle', params: { section: 'gateway' } })}
            disabled={circle.busy}
          />
        </View>
      ) : null}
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
  );
}

const styles = StyleSheet.create({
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
  warn: { color: COLORS.red, fontSize: 12, lineHeight: 17, marginTop: 8 },
});
