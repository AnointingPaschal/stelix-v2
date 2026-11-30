import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeftRight, Compass, History, Home, Settings as SettingsIcon } from 'lucide-react-native';
import { COLORS } from '../../theme';
import { TabIcon } from '../../components/TabIcon';

/** v1 bottom tabs: Home / Bridge / Discover / History / Settings.
 *  Swap stays a route (reachable from Home quick actions and the
 *  token-detail BUY/SELL bar) but is not a tab, as in v1 for Vault.
 *  Vault Hub stays a route (reachable from Discipline / lock links) but is
 *  not a tab, as in v1. Launchpad is admin-only (apps/admin Launchpad
 *  Manager) and has no tab, screen or link in the wallet.
 *
 *  Icons: one family (lucide-react-native), rendered through the shared
 *  TabIcon — the active tab's glyph sits in a solid navy pill (the
 *  portfolio card's navy) with a white glyph, inactive tabs are plain
 *  muted glyphs. The same component drives
 *  components/AppShell.tsx BottomNav (stack screens), so the nav never
 *  changes its look between tab and stack screens.
 *
 *  Floating rounded bar: fully rounded corners, a soft shadow, and an
 *  8px lift off the bottom edge (marginBottom, in flow — the screens'
 *  area shrinks by the same 8px, so no content ever slides under the
 *  bar). Same treatment in AppShell BottomNav, so the two match
 *  exactly. The bar stays full-width (capped at 720px, centred) —
 *  side margins would need absolute positioning, which would let
 *  content slide underneath; the lift + rounding + shadow carry the
 *  floating look instead.
 *
 *  The bar is capped at the same 720px as the screen content column
 *  (components/ui.tsx centeredContent) and centred — on a wide desktop
 *  viewport it used to stretch full-width with the tabs bunched on the
 *  left and a big empty gap on the right. marginHorizontal 'auto'
 *  centres it on web; on phones (< 720px) it is full-width, unchanged.
 *
 *  The gap on the right (2026-11-30): it was NEVER the tab sizing.
 *  The bar has SEVEN routes, not five — Vault and Swap are hidden
 *  routes (tabBarButton null) that still take a flex:1 slot each in
 *  the tab bar, because this version of the tab bar renders an empty
 *  wrapper View around a null button. The five visible tabs therefore
 *  occupied only 5/7 of the bar and the last 2/7 sat empty — exactly
 *  the gap the user kept pointing at (measured: 103px pitch on a
 *  720px bar, 7 x 103 = 721). The fix is tabBarItemStyle
 *  display 'none' on the two hidden routes, so their slots collapse
 *  and the five tabs share the whole bar. Do NOT "fix" the gap with
 *  tabBarItemStyle flex — the items are already flex:1 by default. */
export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: COLORS.navy,
        tabBarInactiveTintColor: COLORS.textMuted,
        // Labels UNDER the icons, exactly like the phone. On a wide
        // desktop viewport the bar otherwise lays the label beside the
        // icon, and at the 720px content width the long labels
        // ("Discover", "Settings") clip with an ellipsis.
        tabBarLabelPosition: 'below-icon',
        tabBarStyle: {
          backgroundColor: '#fff',
          borderRadius: 28,
          borderTopWidth: 0,
          elevation: 12,
          height: 68 + insets.bottom,
          marginBottom: 8,
          marginHorizontal: 'auto',
          maxWidth: 720,
          paddingBottom: 6 + insets.bottom,
          shadowColor: '#0B1220',
          shadowOffset: { height: 8, width: 0 },
          shadowOpacity: 0.12,
          shadowRadius: 20,
          width: '100%',
        },
        // The 6px gap is deliberate: the tab item stacks icon + label
        // with 5px item padding (bottom-tabs tabVerticalUiKit), so the
        // content is pill 32 + gap 6 + label ~13 = 51px in a 52px
        // slot (68 - 6 paddingBottom - 10 item padding). The old 2px
        // gap left the pill's mint glow (radius 8 at the time)
        // washing over the top of the letters — see TabIcon. Keep
        // the gap and the bar height in step, and keep AppShell
        // BottomNav identical.
        tabBarLabelStyle: { fontSize: 11, fontWeight: '700', marginTop: 6 },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Home',
          tabBarIcon: ({ focused }) => <TabIcon icon={Home} active={focused} />,
        }}
      />
      <Tabs.Screen
        name="bridge"
        options={{
          title: 'Bridge',
          tabBarIcon: ({ focused }) => <TabIcon icon={ArrowLeftRight} active={focused} />,
        }}
      />
      <Tabs.Screen
        name="discover"
        options={{
          title: 'Discover',
          tabBarIcon: ({ focused }) => <TabIcon icon={Compass} active={focused} />,
        }}
      />
      <Tabs.Screen
        name="history"
        options={{
          title: 'History',
          tabBarIcon: ({ focused }) => <TabIcon icon={History} active={focused} />,
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: ({ focused }) => <TabIcon icon={SettingsIcon} active={focused} />,
        }}
      />
      {/* Hidden routes: no tab, AND no space in the bar. tabBarButton
          null alone is not enough — the tab bar still renders an empty
          flex:1 wrapper for the route, which ate 2/7 of the bar and
          left the gap on the right. display 'none' collapses the slot
          entirely; the routes stay reachable by router.push. */}
      <Tabs.Screen
        name="vault"
        options={{ tabBarButton: () => null, tabBarItemStyle: { display: 'none' } }}
      />
      <Tabs.Screen
        name="swap"
        options={{ tabBarButton: () => null, tabBarItemStyle: { display: 'none' } }}
      />
    </Tabs>
  );
}
