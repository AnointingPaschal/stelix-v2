/**
 * Custodial-only screens — Send, Swap, Vault Hub, Discipline,
 * Import Token, Add Liquidity — sign with the custodial key, so
 * they must never run while the Circle wallet is the active
 * wallet. While Circle is active they render nothing and send the
 * user back to the Circle Home instead.
 *
 * A wrapper component (not a hook) so screens keep their hook
 * order untouched: wrap the screen's JSX in <CustodialOnly> and
 * the screen's own hooks still run — no signing happens without a
 * tap, and the redirect fires before anything is shown.
 */
import { useEffect } from 'react';
import { router } from 'expo-router';
import { useApp } from '../store/AppContext';
import { isCircleWalletKind } from '../lib/activeWalletKind';

export function CustodialOnly({ children }: { children: React.ReactNode }) {
  const { activeWalletKind } = useApp();
  const isCircle = isCircleWalletKind(activeWalletKind);
  useEffect(() => {
    if (isCircle) router.replace('/(tabs)');
  }, [isCircle]);
  if (isCircle) return null;
  return <>{children}</>;
}
