/** TabIcon — the bottom-nav icon, shared by the native tab bar
 *  ((tabs)/_layout.tsx) and the stack-screen BottomNav (AppShell),
 *  so the nav never changes its look between tab and stack screens.
 *  The active tab's glyph sits in a solid navy pill — the same navy
 *  as the portfolio card — with a white glyph; inactive tabs are
 *  plain muted glyphs. No green anywhere in the menu. Icons are
 *  Lucide (lucide-react-native), one family across the whole app.
 *  The pill is deliberately compact (24px glyph, 4px vertical
 *  padding = 32px tall) so it fits the icon slot with clearance
 *  and never touches the label below it. */
import { StyleSheet, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { COLORS } from '../theme';

export function TabIcon({ icon: Icon, active }: { icon: LucideIcon; active: boolean }) {
  return (
    <View style={[styles.pill, active && styles.pillActive]}>
      <Icon size={24} strokeWidth={active ? 2.4 : 2.0} color={active ? COLORS.textOnNavy : COLORS.textMuted} />
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    alignItems: 'center',
    borderRadius: 999,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 4,
  },
  pillActive: { backgroundColor: COLORS.navy },
});
