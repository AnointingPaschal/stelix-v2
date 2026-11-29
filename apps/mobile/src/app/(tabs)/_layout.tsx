import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowDownUp, Compass, History, Home, Settings as SettingsIcon } from 'lucide-react-native';
import { COLORS } from '../../theme';

/** v1 bottom tabs: Home / Bridge / Discover / History / Settings.
 *  Swap stays a route (reachable from Home quick actions and the
 *  token-detail BUY/SELL bar) but is not a tab, as in v1 for Vault.
 *  Vault Hub stays a route (reachable from Discipline / lock links) but is
 *  not a tab, as in v1. Launchpad is admin-only (apps/admin Launchpad
 *  Manager) and has no tab, screen or link in the wallet.
 *
 *  Icons: one family (lucide-react-native), one stroke width (2), one
 *  size (the tab bar's). The glyphs match components/AppShell.tsx
 *  BottomNav (stack screens) exactly, so the nav never changes its
 *  look between tab and stack screens. */
export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: COLORS.navy,
        tabBarInactiveTintColor: COLORS.textMuted,
        tabBarStyle: {
          backgroundColor: '#fff',
          borderTopColor: COLORS.border,
          height: 60 + insets.bottom,
          paddingBottom: 6 + insets.bottom,
        },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '700' },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Home',
          tabBarIcon: ({ color, size }) => <Home size={size} strokeWidth={2} color={color} />,
        }}
      />
      <Tabs.Screen
        name="bridge"
        options={{
          title: 'Bridge',
          tabBarIcon: ({ color, size }) => <ArrowDownUp size={size} strokeWidth={2} color={color} />,
        }}
      />
      <Tabs.Screen
        name="discover"
        options={{
          title: 'Discover',
          tabBarIcon: ({ color, size }) => <Compass size={size} strokeWidth={2} color={color} />,
        }}
      />
      <Tabs.Screen
        name="history"
        options={{
          title: 'History',
          tabBarIcon: ({ color, size }) => <History size={size} strokeWidth={2} color={color} />,
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: ({ color, size }) => <SettingsIcon size={size} strokeWidth={2} color={color} />,
        }}
      />
      <Tabs.Screen name="vault" options={{ tabBarButton: () => null }} />
      <Tabs.Screen name="swap" options={{ tabBarButton: () => null }} />
    </Tabs>
  );
}
