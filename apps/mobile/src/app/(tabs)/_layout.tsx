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
 *  TabIcon — the active tab's glyph sits in a soft mint pill, inactive
 *  tabs are plain muted glyphs. The same component drives
 *  components/AppShell.tsx BottomNav (stack screens), so the nav never
 *  changes its look between tab and stack screens.
 *
 *  The bar is capped at the same 720px as the screen content column
 *  (components/ui.tsx centeredContent) and centred — on a wide desktop
 *  viewport it used to stretch full-width with the tabs bunched on the
 *  left and a big empty gap on the right. marginHorizontal 'auto'
 *  centres it on web; on phones (< 720px) it is full-width, unchanged.
 *
 *  Spread (2026-11-30): the tab items are content-width by default on
 *  web, so the five tabs bunched on the left of the bar and left an
 *  empty stretch on the right — the gap the user kept pointing at.
 *  tabBarItemStyle flex: 1 makes every tab take an equal fifth of the
 *  bar, so the tabs spread edge to edge on web and on the phone. */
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
        // Every tab takes an equal fifth of the bar — without this the
        // items stay content-width on web and bunch on the left,
        // leaving an empty gap on the right of the menu.
        tabBarItemStyle: { flex: 1 },
        tabBarStyle: {
          backgroundColor: '#fff',
          borderTopColor: COLORS.border,
          elevation: 10,
          height: 60 + insets.bottom,
          marginHorizontal: 'auto',
          maxWidth: 720,
          paddingBottom: 6 + insets.bottom,
          shadowColor: '#0B1220',
          shadowOffset: { height: -6, width: 0 },
          shadowOpacity: 0.08,
          shadowRadius: 16,
          width: '100%',
        },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '700' },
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
      <Tabs.Screen name="vault" options={{ tabBarButton: () => null }} />
      <Tabs.Screen name="swap" options={{ tabBarButton: () => null }} />
    </Tabs>
  );
}
