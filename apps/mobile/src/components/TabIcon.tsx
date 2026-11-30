/** TabIcon — the bottom-nav icon, shared by the native tab bar
 *  ((tabs)/_layout.tsx) and the stack-screen BottomNav (AppShell),
 *  so the nav never changes its look between tab and stack screens.
 *  The active tab's glyph sits in a soft mint pill with a bolder
 *  stroke; inactive tabs are plain muted glyphs. One family
 *  (lucide-react-native), navy + mint, no new dependency. */
import { StyleSheet, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { COLORS } from '../theme';

export function TabIcon({ icon: Icon, active }: { icon: LucideIcon; active: boolean }) {
  return (
    <View style={[styles.pill, active && styles.pillActive]}>
      <Icon size={26} strokeWidth={active ? 2.6 : 2.2} color={active ? COLORS.navy : COLORS.textMuted} />
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    alignItems: 'center',
    borderRadius: 999,
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  pillActive: { backgroundColor: COLORS.mintSoft },
});
