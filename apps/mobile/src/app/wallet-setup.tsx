/** Wallet setup — the single entry point from the Home Wallets sheet.
 *  The sheet itself has only "Wallet 1" (tap to copy) and one
 *  "Import / Create wallet" row; that row opens this page, which has
 *  THREE options: "Create new wallet" (-> /create), "Import existing
 *  wallet" (-> /import), and "Circle wallet" (-> /circle, where the
 *  Circle wallet is created with a PIN — no seed phrase). The Circle
 *  card is the only way to reach Circle creation: the Circle row in
 *  the Wallets sheet is hidden until a Circle wallet exists, so
 *  without this card a Circle wallet could never be created.
 *  There is no separate Switch Wallet / Create New Wallet row in the
 *  sheet any more (removed 2026-11-27 at the user's instruction).
 *
 *  The page is deliberately as rich as the first-run welcome screen:
 *  the three discipline points (Lock it / Set your price / Sell
 *  automatically) sit above the wallet cards. There is NO bottom
 *  menu on this page (removed 2026-11-30 at the user's instruction)
 *  — the back chevron is the way out.
 *
 *  The warning is kept verbatim: new wallets are added alongside the
 *  existing ones — nothing is replaced. Removing a wallet later deletes
 *  it from this device, so back up its seed phrase first. */
import { StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyRound, Lock, Plus, ShieldCheck, Target, TrendingUp } from '../components/icons';
import { COLORS } from '../theme';
import { Btn, Card, ScreenHeader, centeredContent } from '../components/ui';

const POINTS = [
  { icon: <Lock size={18} color={COLORS.mintDark} />, title: 'Lock it', body: 'Move funds into the Vault so they cannot be spent on impulse.' },
  { icon: <Target size={18} color={COLORS.mintDark} />, title: 'Set your price', body: 'Choose a date, a price target, or both. Unlock is whichever comes first.' },
  { icon: <TrendingUp size={18} color={COLORS.mintDark} />, title: 'Sell automatically', body: 'When your target is confirmed, Stelix sells to stablecoin for you.' },
];

export default function WalletSetup() {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.root, centeredContent, { paddingTop: 12 + insets.top, paddingBottom: 24 + insets.bottom }]}>
      <ScreenHeader title="Import / Create wallet" onBack={() => router.back()} />
      <Text style={styles.body}>
        Choose how to set up a wallet on this device.
      </Text>
      {POINTS.map((p) => (
        <View key={p.title} style={styles.point}>
          <View style={styles.pointIcon}>{p.icon}</View>
          <View style={styles.pointMid}>
            <Text style={styles.pointTitle}>{p.title}</Text>
            <Text style={styles.pointBody}>{p.body}</Text>
          </View>
        </View>
      ))}
      <Card style={styles.choice}>
        <View style={styles.choiceRow}>
          <View style={styles.icon}>
            <Plus size={18} color={COLORS.mintDark} />
          </View>
          <View style={styles.choiceMid}>
            <Text style={styles.choiceTitle}>Create new wallet</Text>
            <Text style={styles.choiceBody}>Generate a fresh 12-word seed phrase and a new wallet.</Text>
          </View>
        </View>
        <View style={styles.gap} />
        <Btn label="Create new wallet" onPress={() => router.push('/create')} />
      </Card>
      <Card style={styles.choice}>
        <View style={styles.choiceRow}>
          <View style={styles.icon}>
            <KeyRound size={18} color={COLORS.mintDark} />
          </View>
          <View style={styles.choiceMid}>
            <Text style={styles.choiceTitle}>Import existing wallet</Text>
            <Text style={styles.choiceBody}>Restore a wallet from its 12-word seed phrase or private key.</Text>
          </View>
        </View>
        <View style={styles.gap} />
        <Btn label="Import existing wallet" variant="ghost" onPress={() => router.push('/import')} />
      </Card>
      <Card style={styles.choice}>
        <View style={styles.choiceRow}>
          <View style={styles.icon}>
            <ShieldCheck size={18} color={COLORS.mintDark} />
          </View>
          <View style={styles.choiceMid}>
            <Text style={styles.choiceTitle}>Circle wallet</Text>
            <Text style={styles.choiceBody}>A wallet on Arc with no seed phrase. You approve every transaction with your Circle PIN.</Text>
          </View>
        </View>
        <View style={styles.gap} />
        <Btn label="Create Circle wallet" onPress={() => router.push('/circle')} />
      </Card>
      <Text style={styles.warn}>
        New wallets are added alongside your existing ones — nothing is replaced. Removing a wallet later deletes it from this device, so back up its seed phrase first.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { color: COLORS.textMuted, fontSize: 14, lineHeight: 20, marginTop: 8 },
  choice: { marginTop: 12, padding: 12 },
  choiceBody: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, marginTop: 2 },
  choiceMid: { flex: 1 },
  choiceRow: { alignItems: 'flex-start', flexDirection: 'row', gap: 10 },
  choiceTitle: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  gap: { height: 10 },
  icon: {
    alignItems: 'center',
    backgroundColor: COLORS.mintSoft,
    borderRadius: 999,
    height: 32,
    justifyContent: 'center',
    width: 32,
  },
  point: { alignItems: 'flex-start', flexDirection: 'row', gap: 10, marginTop: 14 },
  pointBody: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, marginTop: 2 },
  pointIcon: {
    alignItems: 'center',
    backgroundColor: COLORS.mintSoft,
    borderRadius: 999,
    height: 32,
    justifyContent: 'center',
    width: 32,
  },
  pointMid: { flex: 1 },
  pointTitle: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  root: { backgroundColor: COLORS.bg, flex: 1, padding: 12 },
  warn: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, marginTop: 12 },
});
