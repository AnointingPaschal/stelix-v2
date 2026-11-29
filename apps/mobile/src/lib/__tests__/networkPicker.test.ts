/**
 * Network picker tests — coming-soon chains appear in the list with a
 * "Coming soon" badge but are visibly disabled and can never be
 * selected; a coming-soon active chain is never the selected row.
 * Built-ins are mainnet-only (2026-11-28): Arc Mainnet is the
 * default, first in the list.
 */
import { CHAINS, getChain } from '../chains';
import { mergeAdminChains, type AdminChainRow } from '../adminChains';
import { filterChainsByMode } from '../adminSync';
import { buildNetworkOptions, selectableChain } from '../networkPicker';

describe('buildNetworkOptions', () => {
  it('lists every active chain, Arc first (default), with native in the sub and no network-type word', () => {
    const opts = buildNetworkOptions(CHAINS, 'arc-mainnet');
    expect(opts.map((o) => o.key)).toEqual([
      'arc-mainnet', 'bnb', 'base', 'ethereum', 'polygon', 'solana', 'plasma', 'pi',
    ]);
    const arc = opts.find((o) => o.key === 'arc-mainnet')!;
    expect(arc.selected).toBe(true);
    expect(arc.disabled).toBe(false);
    expect(arc.badge).toBeUndefined();
    expect(arc.label).toBe('Arc');
    expect(arc.sub).toBe('USDC');
    expect(arc.sub).not.toMatch(/mainnet|testnet/i);
  });

  it('coming-soon chains are shown, disabled, badged — never selected, even when active', () => {
    const opts = buildNetworkOptions(CHAINS, 'pi');
    const o = opts.find((x) => x.key === 'pi')!;
    expect(o.disabled).toBe(true);
    expect(o.badge).toBe('Coming soon');
    expect(o.selected).toBe(false);
    // No row is selected when the current chain itself is coming-soon:
    // the caller must fall back to Arc Mainnet instead of showing a
    // disabled chain as the active network.
    expect(opts.some((x) => x.selected)).toBe(false);
    // Plasma mainnet is usable: shown, enabled, no badge.
    const plasma = opts.find((x) => x.key === 'plasma')!;
    expect(plasma.disabled).toBe(false);
    expect(plasma.badge).toBeUndefined();
    expect(plasma.label).toBe('Plasma');
    expect(plasma.sub).toBe('XPL');
    expect(plasma.sub).not.toMatch(/mainnet|testnet/i);
  });

  it('Arc Mainnet is shown and selectable (the default)', () => {
    const opts = buildNetworkOptions(CHAINS, 'arc-mainnet');
    expect(opts.some((o) => o.key === 'arc-mainnet')).toBe(true);
    expect(selectableChain(CHAINS, 'arc-mainnet')?.id).toBe('arc-mainnet');
  });
});

describe('selectableChain', () => {
  it('returns the chain for usable ids and null for coming-soon, disabled or unknown ids', () => {
    expect(selectableChain(CHAINS, 'arc-mainnet')?.id).toBe('arc-mainnet');
    expect(selectableChain(CHAINS, 'plasma')?.id).toBe('plasma');
    expect(selectableChain(CHAINS, 'pi')).toBeNull();
    expect(selectableChain(CHAINS, 'arc')).toBeNull();
    expect(selectableChain(CHAINS, 'nope')).toBeNull();
  });

  it('an admin-marked coming-soon chain is not selectable even when the built-in says otherwise', () => {
    const merged = CHAINS.map((c) => (c.id === 'plasma' ? { ...c, comingSoon: true } : c));
    expect(selectableChain(merged, 'plasma')).toBeNull();
    expect(buildNetworkOptions(merged, 'arc-mainnet').find((o) => o.key === 'plasma')?.disabled).toBe(true);
    expect(getChain('plasma').comingSoon).toBe(false);
  });
});

describe('live admin sync — Arc switches (2026-11-29)', () => {
  // Chains section of GET /api/sync, version 46, fetched live
  // 2026-11-29: networkMode "mainnet", Arc Testnet inactive, Arc
  // Mainnet active. Only the fields the merge reads are kept.
  const LIVE_SYNC_CHAINS: AdminChainRow[] = [
    { id: 'arc', name: 'Arc Testnet', chain_id: 5042002, rpc_urls: 'https://rpc.testnet.arc.io', explorer_url: 'https://explorer.testnet.arc.io', native_token: 'USDC', native_decimals: 6, stablecoin: 'USDC', stablecoin_address: '0x3600000000000000000000000000000000000000', stablecoin_decimals: 6, dex_router: '0xfA845604F52843a7b5cfA4030120c6238741F420', vault_address: '0x964bC93B65E1df3F6Bf0c44DeBCFFDEA76127Fe9', status: 'live', is_default: 1, is_testnet: 1, active: 0, paired_chain_id: 'arc-mainnet', coming_soon: 0 },
    { id: 'arc-mainnet', name: 'Arc Mainnet', chain_id: 5042, rpc_urls: 'https://rpc.mainnet.arc.io', explorer_url: 'https://explorer.arc.io', native_token: 'USDC', native_decimals: 6, stablecoin: 'USDC', stablecoin_address: '0x3600000000000000000000000000000000000000', stablecoin_decimals: 6, dex_router: '0x53BF6B0684Ec7eF91e1387Da3D1a1769bC5A6F77', vault_address: '0x875C3d3CA3c8E14D293b795225fDd3d6117f4C86', status: 'live', is_default: 0, is_testnet: 0, active: 1, paired_chain_id: 'arc', coming_soon: 0 },
    { id: 'bnb', name: 'BNB Smart Chain', chain_id: 56, rpc_urls: 'https://bsc-dataseed.bnbchain.org', explorer_url: 'https://bscscan.com', native_token: 'BNB', native_decimals: 18, stablecoin: 'USDT', stablecoin_address: '0x55d398326f99059fF775485246999027B3197955', stablecoin_decimals: 6, dex_router: '0x10ED43C718714eb63d5aA57B78B54704E256024E', vault_address: '0x1d5A6D72273aC802246D8ccdd0cdd2739F988ffc', status: 'live', is_default: 0, is_testnet: 0, active: 1, paired_chain_id: 'bnb-testnet', coming_soon: 0 },
    { id: 'bnb-testnet', name: 'BNB Testnet', chain_id: 97, rpc_urls: 'https://bsc-testnet-dataseed.bnbchain.org', explorer_url: 'https://testnet.bscscan.com', native_token: 'tBNB', native_decimals: 18, stablecoin: 'BUSD', stablecoin_address: '0x78867BbEeF44f2326bF8DDd1941a4439382EF2A7', stablecoin_decimals: 18, dex_router: '0x9Ac64Cc6e4415144C455BD8E4837Fea55603e5c3', vault_address: null, status: 'testnet', is_default: 0, is_testnet: 1, active: 0, paired_chain_id: 'bnb', coming_soon: 0 },
    { id: 'base', name: 'Base', chain_id: 8453, rpc_urls: 'https://mainnet.base.org', explorer_url: 'https://basescan.org', native_token: 'ETH', native_decimals: 18, stablecoin: 'USDC', stablecoin_address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', stablecoin_decimals: 6, dex_router: '0x2626664c2603336E57B271c5C0b26F421741e481', vault_address: null, status: 'live', is_default: 0, is_testnet: 0, active: 1, paired_chain_id: 'base-sepolia', coming_soon: 1 },
    { id: 'ethereum', name: 'Ethereum', chain_id: 1, rpc_urls: 'https://eth.llamarpc.com', explorer_url: 'https://etherscan.io', native_token: 'ETH', native_decimals: 18, stablecoin: 'USDT', stablecoin_address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', stablecoin_decimals: 6, dex_router: '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D', vault_address: null, status: 'live', is_default: 0, is_testnet: 0, active: 1, paired_chain_id: 'ethereum-sepolia', coming_soon: 1 },
    { id: 'pi', name: 'Pi Network', chain_id: 0, rpc_urls: 'https://api.mainnet.minepi.com', explorer_url: 'https://blockexplorer.minepi.com', native_token: 'PI', native_decimals: 7, stablecoin: '', stablecoin_address: '', stablecoin_decimals: 7, dex_router: '', vault_address: null, status: 'live', is_default: 0, is_testnet: 0, active: 1, paired_chain_id: 'pi-testnet', coming_soon: 1 },
    { id: 'plasma', name: 'Plasma', chain_id: 9745, rpc_urls: 'https://rpc.plasma.to', explorer_url: 'https://plasmascan.to', native_token: 'XPL', native_decimals: 18, stablecoin: 'USDT0', stablecoin_address: '0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb', stablecoin_decimals: 6, dex_router: '0x807F4E281B7A3B324825C64ca53c69F0b418dE40', vault_address: null, status: 'live', is_default: 0, is_testnet: 0, active: 0, paired_chain_id: 'plasma-testnet', coming_soon: 0 },
    { id: 'polygon', name: 'Polygon', chain_id: 137, rpc_urls: 'https://polygon-rpc.com', explorer_url: 'https://polygonscan.com', native_token: 'MATIC', native_decimals: 18, stablecoin: 'USDC', stablecoin_address: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', stablecoin_decimals: 6, dex_router: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', vault_address: null, status: 'live', is_default: 0, is_testnet: 0, active: 0, paired_chain_id: 'polygon-amoy', coming_soon: 1 },
    { id: 'solana', name: 'Solana', chain_id: 101, rpc_urls: 'https://api.mainnet-beta.solana.com', explorer_url: 'https://solscan.io', native_token: 'SOL', native_decimals: 9, stablecoin: 'USDC', stablecoin_address: '', stablecoin_decimals: 6, dex_router: '', vault_address: null, status: 'live', is_default: 0, is_testnet: 0, active: 1, paired_chain_id: null, coming_soon: 1 },
  ];

  function mainnetVisible() {
    const merged = mergeAdminChains(CHAINS, LIVE_SYNC_CHAINS);
    return filterChainsByMode(merged, 'mainnet');
  }

  it('mainnet mode shows exactly one Arc row — Arc Mainnet, enabled, labelled "Arc"', () => {
    const visible = mainnetVisible();
    const opts = buildNetworkOptions(visible, 'bnb');
    const arcs = opts.filter((o) => o.key === 'arc-mainnet' || o.key === 'arc');
    expect(arcs).toHaveLength(1);
    expect(arcs[0].key).toBe('arc-mainnet');
    expect(arcs[0].label).toBe('Arc');
    expect(arcs[0].disabled).toBe(false);
    expect(arcs[0].badge).toBeUndefined();
    expect(arcs[0].sub).toBe('USDC');
    expect(arcs[0].selected).toBe(false); // current chain is BNB here
  });

  it('tapping Arc selects Arc Mainnet (the merged chain is usable)', () => {
    const visible = mainnetVisible();
    const c = selectableChain(visible, 'arc-mainnet');
    expect(c).not.toBeNull();
    expect(c?.id).toBe('arc-mainnet');
    expect(c?.chainId).toBe(5042);
    expect(c?.rpcUrl).toBe('https://rpc.mainnet.arc.io');
    // And the picker marks it selected once it is the active chain.
    const opts = buildNetworkOptions(visible, 'arc-mainnet');
    expect(opts.find((o) => o.key === 'arc-mainnet')?.selected).toBe(true);
  });

  it('when both Arc entries are live they are separate rows with distinct labels', () => {
    const rows = LIVE_SYNC_CHAINS.map((r) =>
      r.id === 'arc' ? { ...r, active: 1 } : r,
    );
    const merged = mergeAdminChains(CHAINS, rows);
    // Mode "all" (null): both Arc variants are listed.
    const all = filterChainsByMode(merged, null);
    const opts = buildNetworkOptions(all, 'bnb');
    const labels = opts.filter((o) => o.key === 'arc' || o.key === 'arc-mainnet').map((o) => o.label);
    expect(labels).toEqual(['Arc (5042)', 'Arc (5042002)']);
    expect(selectableChain(all, 'arc')?.chainId).toBe(5042002);
    expect(selectableChain(all, 'arc-mainnet')?.chainId).toBe(5042);
  });

  it('an admin-disabled Arc Mainnet never becomes selectable', () => {
    const rows = LIVE_SYNC_CHAINS.map((r) =>
      r.id === 'arc-mainnet' ? { ...r, active: 0 } : r,
    );
    const visible = filterChainsByMode(mergeAdminChains(CHAINS, rows), 'mainnet');
    expect(selectableChain(visible, 'arc-mainnet')).toBeNull();
    expect(buildNetworkOptions(visible, 'bnb').some((o) => o.key === 'arc-mainnet')).toBe(false);
  });
});
