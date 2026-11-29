/**
 * Activity alerts (src/lib/activityAlerts.ts) — the on-device alert
 * catalog: tx outcomes from the receipt poller, incoming receives from
 * balance growth, and lock events from the lock refresh.
 *
 * Every alert fires exactly once (dedupe by key), in plain user
 * language — the last test asserts no alert copy ever contains an
 * infrastructure word.
 */
import {
  buildBridgeReceivedAlert,
  buildBridgeSentAlert,
  buildTxAlert,
  checkLockAlerts,
  detectIncomingReceives,
  fireActivityAlert,
  fireTxStatusAlert,
  formatRawAmount,
  resetNotifiedAlertsForTests,
  type ActivityAlert,
  type AlertSink,
  type BalanceSnapshot,
} from '../activityAlerts';
import { pollPendingLocalTxs, recordLocalTx, clearAllLocalHistory } from '../localHistory';
import type { LocalTxRecord } from '../localHistory';
import type { BullLock } from '../vault';
import type { TokenBalance } from '../balances';

const NOW = 1_783_000_000_000;
const DAY = 86_400_000;
const WALLET = '0xCca907AE079DB7638A4d2D3e82defaea5FBDF383';

function makeTx(over: Partial<LocalTxRecord> = {}): LocalTxRecord {
  return {
    hash: '0xabc123',
    chain: 'arc-mainnet',
    wallet: WALLET.toLowerCase(),
    type: 'send',
    tokenSymbol: 'USDC',
    tokenAddress: '0xusdc',
    amount: '50',
    amountRaw: '50000000',
    from: WALLET.toLowerCase(),
    to: '0xrecipient00000000000000000000000000000001',
    timestamp: NOW,
    status: 'pending',
    blockNumber: null,
    ...over,
  };
}

function makeLock(over: Partial<BullLock> = {}): BullLock {
  return {
    id: 'onchain-arc-mainnet-1',
    chainId: 'arc-mainnet',
    tokenSymbol: 'STX',
    tokenAddress: '0xstx',
    amount: 1000,
    amountRemaining: 1000,
    entryPrice: 0.1,
    unlockTime: NOW + 30 * DAY,
    targetPrice: 0.3,
    targetMultiple: 3,
    ladder: [
      { multiple: 2, percent: 25, status: 'pending' },
      { multiple: 3, percent: 25, status: 'pending' },
    ],
    trailingStopBps: null,
    peakPrice: 0.1,
    breakMode: 'penalty',
    penaltyBps: 500,
    autoSell: true,
    slippageBps: 150,
    minReceiveUsd: 0,
    status: 'active',
    createdAt: NOW,
    ...over,
  };
}

function makeToken(over: Partial<TokenBalance> = {}): TokenBalance {
  return {
    symbol: 'USDC',
    name: 'USD Coin',
    chainId: 'arc-mainnet',
    address: '0xusdc',
    decimals: 6,
    balance: 1,
    balanceRaw: '1000000',
    locked: 0,
    priceUsd: 1,
    price: 1,
    priceSource: 'unavailable',
    priceUpdatedAt: null,
    isSpam: false,
    ...over,
  };
}

function makeSink(enabled = true): AlertSink & { showLocal: jest.Mock; addToFeed: jest.Mock } {
  return {
    isEnabled: () => enabled,
    showLocal: jest.fn(async () => {}),
    addToFeed: jest.fn(),
  };
}

const BANNED = /mainnet|testnet|admin|sync|contract|keeper|attestation|cctp|router/i;

function assertPlainLanguage(alerts: ActivityAlert[]): void {
  for (const a of alerts) {
    expect(`${a.title} ${a.body}`).not.toMatch(BANNED);
  }
}

describe('formatRawAmount (BigInt, truncated, never rounded up)', () => {
  it('formats whole and fractional amounts', () => {
    expect(formatRawAmount('123456789', 6)).toBe('123.456789');
    expect(formatRawAmount('1000000', 6)).toBe('1');
    expect(formatRawAmount('1500000000000000000', 18)).toBe('1.5');
    expect(formatRawAmount('1000000000000000000', 18)).toBe('1');
  });

  it('truncates rather than rounding up', () => {
    expect(formatRawAmount('1999999', 6)).toBe('1.999999');
    expect(formatRawAmount('1234567890123', 6)).toBe('1234567.890123');
  });

  it('never reports a real receipt as zero', () => {
    expect(formatRawAmount('1', 18)).toBe('<0.000001');
    expect(formatRawAmount('0', 6)).toBe('0');
    expect(formatRawAmount('not-a-number', 6)).toBe('0');
  });
});

describe('buildTxAlert — the poller outcome catalog', () => {
  it('send confirmed names the amount, token and recipient', () => {
    const alert = buildTxAlert(makeTx({ type: 'send' }), 'confirmed', NOW);
    expect(alert).not.toBeNull();
    expect(alert!.title).toBe('Sent 50 USDC');
    expect(alert!.body).toContain('0xreci');
    expect(alert!.route).toEqual({ screen: 'tx', hash: '0xabc123' });
    expect(alert!.key).toBe('send-confirmed-0xabc123');
  });

  it('send failed says nothing was sent', () => {
    const alert = buildTxAlert(makeTx({ type: 'send' }), 'failed', NOW);
    expect(alert!.title).toBe('Send failed');
    expect(alert!.body).toMatch(/Nothing was sent/);
  });

  it('swap confirmed and failed', () => {
    expect(buildTxAlert(makeTx({ type: 'swap', amount: '10', tokenSymbol: 'ETH' }), 'confirmed', NOW)!.title).toBe(
      'Swap complete',
    );
    expect(buildTxAlert(makeTx({ type: 'swap', amount: '10', tokenSymbol: 'ETH' }), 'failed', NOW)!.title).toBe(
      'Swap failed',
    );
  });

  it('lock confirmed routes to the token', () => {
    const alert = buildTxAlert(makeTx({ type: 'lock', amount: '1000', tokenSymbol: 'STX' }), 'confirmed', NOW);
    expect(alert!.title).toBe('Lock created');
    expect(alert!.route).toEqual({ screen: 'token', symbol: 'STX' });
    expect(buildTxAlert(makeTx({ type: 'lock' }), 'failed', NOW)!.title).toBe('Lock failed');
  });

  it('claim confirmed and failed', () => {
    expect(buildTxAlert(makeTx({ type: 'claim' }), 'confirmed', NOW)!.title).toBe('Claim complete');
    expect(buildTxAlert(makeTx({ type: 'claim' }), 'failed', NOW)!.body).toMatch(/still locked/);
  });

  it('tells a break request (amount 0) from a break execution', () => {
    const requested = buildTxAlert(makeTx({ type: 'break', amountRaw: '0', amount: '0' }), 'confirmed', NOW);
    expect(requested!.title).toBe('Break requested');
    expect(requested!.body).toMatch(/cooling off/);
    const executed = buildTxAlert(makeTx({ type: 'break', amount: '900', tokenSymbol: 'STX' }), 'confirmed', NOW);
    expect(executed!.title).toBe('Break complete');
    expect(buildTxAlert(makeTx({ type: 'break' }), 'failed', NOW)!.title).toBe('Break failed');
  });

  it('bridge confirmed uses the bridge-sent key (shared with the bridge screen)', () => {
    const alert = buildTxAlert(makeTx({ type: 'bridge', amount: '25' }), 'confirmed', NOW);
    expect(alert!.key).toBe('bridge-sent-0xabc123');
    expect(alert!.title).toBe('Bridge sent');
    expect(buildTxAlert(makeTx({ type: 'bridge' }), 'failed', NOW)!.title).toBe('Bridge failed');
  });

  it('approvals never alert', () => {
    expect(buildTxAlert(makeTx({ type: 'approve' }), 'confirmed', NOW)).toBeNull();
    expect(buildTxAlert(makeTx({ type: 'approve' }), 'failed', NOW)).toBeNull();
  });

  it('every tx alert is plain user language', () => {
    const alerts = (['send', 'swap', 'lock', 'claim', 'break', 'bridge'] as const).flatMap((type) => [
      buildTxAlert(makeTx({ type }), 'confirmed', NOW)!,
      buildTxAlert(makeTx({ type }), 'failed', NOW)!,
    ]);
    assertPlainLanguage(alerts);
  });
});

describe('bridge alerts', () => {
  it('sent and received share the burn-hash key scheme and name the destination', () => {
    const sent = buildBridgeSentAlert({ hash: '0xBURN', amount: '25', symbol: 'USDC', destName: 'Base', now: NOW });
    expect(sent.key).toBe('bridge-sent-0xburn');
    expect(sent.body).toContain('Base');
    const received = buildBridgeReceivedAlert({ burnHash: '0xBURN', amount: '25', symbol: 'USDC', destName: 'Base', now: NOW });
    expect(received.key).toBe('bridge-received-0xburn');
    expect(received.title).toBe('You received 25 USDC');
    assertPlainLanguage([sent, received]);
  });
});

describe('fireActivityAlert — dedupe', () => {
  beforeEach(async () => {
    await resetNotifiedAlertsForTests();
  });

  it('fires once per key, even across repeated calls', async () => {
    const sink = makeSink();
    const alert = buildTxAlert(makeTx(), 'confirmed', NOW)!;
    expect(await fireActivityAlert(alert, sink)).toBe('fired');
    expect(await fireActivityAlert(alert, sink)).toBe('duplicate');
    expect(await fireActivityAlert(alert, sink)).toBe('duplicate');
    expect(sink.showLocal).toHaveBeenCalledTimes(1);
    expect(sink.addToFeed).toHaveBeenCalledTimes(1);
  });

  it('fires nothing when alerts are off', async () => {
    const sink = makeSink(false);
    expect(await fireActivityAlert(buildTxAlert(makeTx(), 'confirmed', NOW)!, sink)).toBe('disabled');
    expect(sink.showLocal).not.toHaveBeenCalled();
    expect(sink.addToFeed).not.toHaveBeenCalled();
  });

  it('fireTxStatusAlert skips types with no alert', async () => {
    const sink = makeSink();
    expect(await fireTxStatusAlert(makeTx({ type: 'approve' }), 'confirmed', sink)).toBe('no-alert');
    expect(sink.showLocal).not.toHaveBeenCalled();
  });
});

describe('detectIncomingReceives', () => {
  const prev: BalanceSnapshot = { '0xusdc': '1000000' };

  it('alerts on a balance increase with no local tx', () => {
    const alerts = detectIncomingReceives(prev, [makeToken({ balanceRaw: '1500000', balance: 1.5 })], [], NOW);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].title).toBe('You received 0.5 USDC');
    expect(alerts[0].route).toEqual({ screen: 'token', symbol: 'USDC' });
    assertPlainLanguage(alerts);
  });

  it('never alerts on the first snapshot (baseline)', () => {
    expect(detectIncomingReceives(null, [makeToken()], [], NOW)).toEqual([]);
  });

  it('never alerts on a decrease or no change', () => {
    expect(detectIncomingReceives(prev, [makeToken({ balanceRaw: '500000' })], [], NOW)).toEqual([]);
    expect(detectIncomingReceives(prev, [makeToken()], [], NOW)).toEqual([]);
  });

  it('ignores a newly watched token (no previous balance)', () => {
    expect(detectIncomingReceives(prev, [makeToken({ address: '0xnew', symbol: 'NEW', balanceRaw: '7000000' })], [], NOW)).toEqual([]);
  });

  it('skips an increase explained by a recent swap (any tx within 10 min)', () => {
    const swap = makeTx({ type: 'swap', tokenSymbol: 'ETH', tokenAddress: '0xeth', timestamp: NOW - 5 * 60 * 1000 });
    expect(detectIncomingReceives(prev, [makeToken({ balanceRaw: '1500000' })], [swap], NOW)).toEqual([]);
  });

  it('skips an increase explained by a same-token tx within 60 min (bridge leg)', () => {
    const bridge = makeTx({ type: 'bridge', timestamp: NOW - 30 * 60 * 1000 });
    expect(detectIncomingReceives(prev, [makeToken({ balanceRaw: '1500000' })], [bridge], NOW)).toEqual([]);
  });

  it('alerts when the only local tx is old', () => {
    const old = makeTx({ type: 'swap', timestamp: NOW - 2 * 60 * 60 * 1000 });
    const alerts = detectIncomingReceives(prev, [makeToken({ balanceRaw: '1500000' })], [old], NOW);
    expect(alerts).toHaveLength(1);
  });

  it('formats the received amount from raw units (BigInt, never float)', () => {
    const alerts = detectIncomingReceives(
      { '0xstx': '1000000000000000000000' },
      [makeToken({ address: '0xstx', symbol: 'STX', decimals: 18, balanceRaw: '1000500000000000000000' })],
      [],
      NOW,
    );
    expect(alerts[0].title).toBe('You received 0.5 STX');
  });
});

describe('checkLockAlerts', () => {
  it('alerts when the unlock date is reached while the lock is open', () => {
    const alerts = checkLockAlerts(null, [makeLock({ unlockTime: NOW - 1000 })], NOW);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].key).toBe('lock-matured-onchain-arc-mainnet-1');
    expect(alerts[0].title).toBe('Your lock is ready to claim');
    expect(alerts[0].route).toEqual({ screen: 'lock', lockId: 'onchain-arc-mainnet-1' });
    assertPlainLanguage(alerts);
  });

  it('does not alert before the unlock date, or when maturity reminders are off', () => {
    expect(checkLockAlerts(null, [makeLock()], NOW)).toEqual([]);
    expect(
      checkLockAlerts(null, [makeLock({ unlockTime: NOW - 1000 })], NOW, { maturityReminders: false }),
    ).toEqual([]);
  });

  it('alerts when the highest price seen reaches the target', () => {
    const alerts = checkLockAlerts(null, [makeLock({ peakPrice: 0.3 })], NOW);
    expect(alerts.some((a) => a.key === 'lock-target-onchain-arc-mainnet-1' && a.kind === 'target')).toBe(true);
  });

  it('alerts on break requested, break executed and target-triggered transitions', () => {
    const before = makeLock();
    const requested = checkLockAlerts([before], [makeLock({ breakRequestedAt: NOW })], NOW);
    expect(requested.some((a) => a.key.startsWith('lock-break-requested-'))).toBe(true);

    const broken = checkLockAlerts([before], [makeLock({ status: 'broken' })], NOW);
    expect(broken.some((a) => a.key === 'lock-break-executed-onchain-arc-mainnet-1')).toBe(true);

    const triggered = checkLockAlerts([before], [makeLock({ status: 'target-triggered' })], NOW);
    expect(triggered.some((a) => a.key === 'lock-triggered-onchain-arc-mainnet-1' && a.kind === 'autosell')).toBe(true);
  });

  it('alerts when a ladder stage flips to sold', () => {
    const before = makeLock();
    const after = makeLock({ ladder: [
      { multiple: 2, percent: 25, status: 'sold' },
      { multiple: 3, percent: 25, status: 'pending' },
    ] });
    const alerts = checkLockAlerts([before], [after], NOW);
    expect(alerts.some((a) => a.key === 'lock-stage-sold-onchain-arc-mainnet-1-0')).toBe(true);
  });

  it('does not re-alert a transition it already saw', () => {
    const before = makeLock({ status: 'broken' });
    expect(checkLockAlerts([before], [makeLock({ status: 'broken' })], NOW)).toEqual([]);
  });
});

describe('poller wiring — onStatusChange fires the tx alert once', () => {
  beforeEach(async () => {
    await clearAllLocalHistory();
    await resetNotifiedAlertsForTests();
  });

  it('a pending send that confirms fires exactly one alert', async () => {
    const sink = makeSink();
    await recordLocalTx(makeTx({ status: 'pending', timestamp: NOW }));
    const fakeFetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ result: { status: '0x1', blockNumber: '0x10' } }),
    })) as unknown as typeof fetch;
    const seen: { hash: string; next: string }[] = [];
    const res = await pollPendingLocalTxs({
      fetchImpl: fakeFetch,
      now: NOW + 60_000,
      onStatusChange: (record, _prev, next) => {
        seen.push({ hash: record.hash, next });
        if (next === 'confirmed' || next === 'failed') void fireTxStatusAlert(record, next, sink);
      },
    });
    expect(res.confirmed).toBe(1);
    expect(seen).toEqual([{ hash: '0xabc123', next: 'confirmed' }]);
    // The callback fires async — let the whole promise chain land.
    await new Promise((r) => setTimeout(r, 50));
    expect(sink.showLocal).toHaveBeenCalledTimes(1);
    expect(sink.addToFeed).toHaveBeenCalledTimes(1);
    expect(sink.addToFeed.mock.calls[0][0].title).toBe('Sent 50 USDC');
  });
});
