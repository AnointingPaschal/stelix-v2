/** TabIcon — the bottom-nav icon, shared by the native tab bar
 *  ((tabs)/_layout.tsx) and the stack-screen BottomNav (AppShell),
 *  so the nav never changes its look between tab and stack screens.
 *  The active tab's glyph sits in a solid navy pill — the same navy
 *  as the portfolio card — with a white glyph; inactive tabs are
 *  plain muted glyphs. No green anywhere in the menu. Icons are
 *  Lucide (lucide-react-native), one family across the whole app.
 *  The pill is deliberately compact (24px glyph, 4px vertical
 *  padding = 32px tall) so it fits the icon slot with clearance
 *  and never touches the label below it.
 *
 *  The active pill eases in with a short spring (scale 0.92 → 1)
 *  when a tab becomes active, so the switch glides instead of
 *  snapping — the same animation on both bars, since both render
 *  this component. The active pill also carries a subtle mint glow
 *  (mint shadow, low opacity) under the navy — the one place mint
 *  is allowed near the menu. */
import { useEffect, useState } from 'react';
import { Animated, StyleSheet } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { COLORS } from '../theme';

export function TabIcon({ icon: Icon, active }: { icon: LucideIcon; active: boolean }) {
  // One Animated.Value for the life of this tab icon (useState
  // initializer, never a ref read during render).
  const [scale] = useState(() => new Animated.Value(active ? 1 : 0.92));
  useEffect(() => {
    Animated.spring(scale, {
      toValue: active ? 1 : 0.92,
      friction: 20,
      tension: 300,
      useNativeDriver: true,
    }).start();
  }, [active, scale]);
  return (
    <Animated.View style={[styles.pill, active && styles.pillActive, { transform: [{ scale }] }]}>
      <Icon size={24} strokeWidth={active ? 2.4 : 2.0} color={active ? COLORS.textOnNavy : COLORS.textMuted} />
    </Animated.View>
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
  pillActive: {
    backgroundColor: COLORS.navy,
    elevation: 4,
    shadowColor: COLORS.mint,
    shadowOffset: { height: 2, width: 0 },
    shadowOpacity: 0.35,
    shadowRadius: 8,
  },
});
