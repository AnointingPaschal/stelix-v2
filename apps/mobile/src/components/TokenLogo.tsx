/** TokenLogo — real token logo in a circle, letter fallback only while
 *  loading or when no source has a logo (or a plain neutral circle when
 *  the caller passes fallback="plain", e.g. the Swap selectors — a
 *  letter there would read like a logo that is not there). Same 44px
 *  navy circle as the v1 letter avatar, so rows keep their exact
 *  layout.
 *
 *  Resolution goes through lib/tokenLogos, with the Stelix sources first:
 *  the token registry logo (admin-verified, uploaded as a file from the
 *  Launchpad page) and the on-chain factory logoURI (recorded with the
 *  token at creation, so it shows wherever the address is imported) —
 *  then Trust Wallet -> DexScreener -> GeckoTerminal -> CoinGecko ->
 *  token lists, cached in memory + local storage. A stored `logoUrl`
 *  (saved at import time, after the user saw the preview) wins over
 *  re-resolution. An <Image> onError also falls back to the letter — a
 *  broken remote image never shows as a blank circle. */
import { useEffect, useRef, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../theme';
import { findRegistryToken } from '../lib/adminSync';
import { fetchFactoryLogo, getCachedLogo, resolveTokenLogo } from '../lib/tokenLogos';
import { useAppOptional } from '../store/AppContext';

export interface TokenLogoProps {
  chainId: string;
  /** '' = the chain's native asset. */
  address: string;
  symbol: string;
  /** Diameter in px. Defaults to the v1 avatar size (44). */
  size?: number;
  /** Logo URL already verified at import time — used as-is, no re-fetch. */
  logoUrl?: string | null;
  /** Letter-fallback tone: 'navy' (white letter, My Assets) or 'light'
   *  (dark letter on muted bg, Discover / Swap pickers). Default navy. */
  fallbackTone?: 'navy' | 'light';
  /**
   * What shows when no logo can be resolved (or the image fails to
   * load). 'letter' (default) is the v1 letter avatar. 'plain' is a
   * bare neutral circle — no text, no broken image — for compact
   * surfaces like the Swap selectors, where a letter reads like a
   * logo that is not there.
   */
  fallback?: 'letter' | 'plain';
}

export function useTokenLogo(
  chainId: string,
  address: string,
  logoUrl?: string | null,
): { uri: string | null; loading: boolean } {
  const [uri, setUri] = useState<string | null>(logoUrl ?? null);
  const [loading, setLoading] = useState(!logoUrl);
  const mounted = useRef(true);
  // Registry + factory sources come from the admin sync (optional — the
  // hook also renders outside the provider in tests).
  const app = useAppOptional();
  const adminTokens = app?.adminTokens;
  const availableChains = app?.availableChains;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (logoUrl) {
      setUri(logoUrl);
      setLoading(false);
      return;
    }
    // Stelix registry logo (admin-verified) — used as-is, no re-fetch.
    const registryLogo = adminTokens ? findRegistryToken(adminTokens, chainId, address)?.logoUrl ?? null : null;
    if (registryLogo) {
      setUri(registryLogo);
      setLoading(false);
      return;
    }
    const cached = getCachedLogo(chainId, address);
    if (cached?.url) {
      setUri(cached.url);
      setLoading(false);
      return;
    }
    if (cached && cached.url === null) {
      // Known "no logo anywhere" — don't re-fetch, show the letter.
      setUri(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const chain = availableChains?.find((c) => c.id === chainId);
    void resolveTokenLogo(chainId, address, {
      // On-chain factory logoURI, when this chain has a factory — the
      // logo recorded with the token at creation.
      factoryLogo: chain ? () => fetchFactoryLogo(chain, address) : undefined,
    })
      .then((r) => {
        if (!cancelled && mounted.current) {
          setUri(r.url);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled && mounted.current) {
          setUri(null);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [chainId, address, logoUrl, adminTokens, availableChains]);

  return { uri, loading };
}

export function TokenLogo({ chainId, address, symbol, size = 44, logoUrl, fallbackTone = 'navy', fallback = 'letter' }: TokenLogoProps) {
  const { uri } = useTokenLogo(chainId, address, logoUrl);
  const [failed, setFailed] = useState(false);

  // Reset the broken-image flag when the token changes.
  const key = `${chainId}:${address}:${uri ?? ''}`;
  const prevKey = useRef(key);
  if (prevKey.current !== key) {
    prevKey.current = key;
    if (failed) setFailed(false);
  }

  const letter = (symbol || '?').slice(0, 1).toUpperCase();
  if (uri && !failed) {
    return (
      <Image
        source={{ uri }}
        style={[styles.image, { width: size, height: size, borderRadius: size / 2 }]}
        onError={() => setFailed(true)}
        accessibilityLabel={`${symbol} logo`}
      />
    );
  }
  // Plain fallback: a bare neutral circle — never a broken image and
  // never a letter standing in for a logo that does not exist.
  if (fallback === 'plain') {
    return (
      <View
        style={[
          styles.fallback,
          styles.fallbackLight,
          { width: size, height: size, borderRadius: size / 2 },
        ]}
        accessibilityLabel={`${symbol} logo unavailable`}
      />
    );
  }
  return (
    <View
      style={[
        styles.fallback,
        fallbackTone === 'light' && styles.fallbackLight,
        { width: size, height: size, borderRadius: size / 2 },
      ]}
    >
      <Text
        style={[
          styles.letter,
          fallbackTone === 'light' && styles.letterLight,
          { fontSize: Math.max(12, Math.round(size * 0.36)) },
        ]}
      >
        {letter}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fallback: {
    alignItems: 'center',
    backgroundColor: COLORS.navy,
    justifyContent: 'center',
  },
  fallbackLight: {
    backgroundColor: COLORS.bgMuted,
    borderColor: COLORS.border,
    borderWidth: 1,
  },
  image: {
    backgroundColor: COLORS.bgMuted,
  },
  letter: { color: '#fff', fontWeight: '800' },
  letterLight: { color: COLORS.text },
});
