/**
 * Normal bridge (LI.FI) — quote parsing, fallback routes, execution
 * guards and status polling. No live network is touched: fetch is
 * mocked and signing is never attempted against a real chain.
 */
import { ethers } from 'ethers';
import {
  ARC_NATIVE_USDC_ADDRESS,
  LIFI_DIAMOND_ADDRESSES,
  WKC_BNB_ADDRESS,
  bridgeTokensForChain,
  executeBridge,
  findFallbackQuote,
  getBridgeQuote,
  lifiTokenAddress,
  parseLifiQuote,
  pollBridgeStatus,
  supportedNormalBridgeChains,
  type BridgeQuoteRequest,
  type BridgeToken,
  type LifiQuote,
} from '../bridge';
import { CHAINS, getChain } from '../chains';

const USER = '0xCca907AE079DB7638A4d2D3e82defaea5FBDF383';
const DIAMOND_BNB = '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE';

const bnb = getChain('bnb');
const arc = getChain('arc-mainnet');
const plasma = getChain('plasma');

function token(chainId: string, address: string, symbol: string, decimals: number): BridgeToken {
  return { chainId, address, symbol, name: symbol, decimals };
}

const BNB_NATIVE = token('bnb', '', 'BNB', 18);
const USDT_BNB = token('bnb', '0x55d398326f99059fF775485246999027B3197955', 'USDT', 18);
const USDC_BASE = token('base', '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'USDC', 6);

function quoteBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'q-1',
    type: 'lifi',
    tool: 'stargateV2',
    toolDetails: { key: 'stargateV2', name: 'Stargate', logoURI: 'https://example.com/s.svg' },
    action: {
      fromChainId: 56,
      toChainId: 8453,
      fromToken: { address: '0x0000000000000000000000000000000000000000', symbol: 'BNB', decimals: 18, chainId: 56, name: 'BNB' },
      toToken: { address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', symbol: 'USDC', decimals: 6, chainId: 8453, name: 'USD Coin' },
      fromAmount: '1000000000000000000',
      slippage: 0.005,
      fromAddress: USER,
      toAddress: USER,
    },
    estimate: {
      fromAmount: '1000000000000000000',
      toAmount: '999000000',
      toAmountMin: '994000000',
      approvalAddress: DIAMOND_BNB,
      executionDuration: 180,
      feeCosts: [{ name: 'LI.FI Fee', amountUSD: '0.50' }],
      gasCosts: [
        {
          type: 'SEND',
          price: '1000000000',
          estimate: '250000',
          limit: '312500',
          amount: '250000000000000',
          amountUSD: '0.14',
          token: { address: '0x0000000000000000000000000000000000000000', symbol: 'BNB', decimals: 18, chainId: 56, name: 'BNB' },
        },
      ],
    },
    transactionRequest: {
      from: USER,
      to: DIAMOND_BNB,
      chainId: 56,
      data: '0x1234abcd',
      value: '0xde0b6b3a7640000',
      gasPrice: '0x3b9aca00',
      gasLimit: '0x4c4b40',
    },
    ...over,
  };
}

function req(over: Partial<BridgeQuoteRequest> = {}): BridgeQuoteRequest {
  return {
    fromChainId: 'bnb',
    toChainId: 'base',
    fromToken: BNB_NATIVE,
    toToken: USDC_BASE,
    fromAmountRaw: 10n ** 18n,
    fromAddress: USER,
    ...over,
  };
}

function mockFetch(body: unknown, ok = true) {
  return jest.fn(async () => ({ ok, status: ok ? 200 : 400, json: async () => body }));
}

describe('LI.FI diamond table (verified addresses)', () => {
  it('BNB / Ethereum / Base / Polygon share one diamond address', () => {
    for (const id of [1, 56, 137, 8453]) {
      expect(LIFI_DIAMOND_ADDRESSES[id]).toBe('0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE');
    }
  });

  it('Arc and Plasma have their own diamond addresses from the live /v1/chains response', () => {
    expect(LIFI_DIAMOND_ADDRESSES[5042]).toBe('0xA4072583658Fae592A3506A42431cb6316a8d40b');
    expect(LIFI_DIAMOND_ADDRESSES[9745]).toBe('0x026F252016A7C47CDEf1F05a3Fc9E20C92a49C37');
    for (const addr of Object.values(LIFI_DIAMOND_ADDRESSES)) {
      expect(ethers.isAddress(addr)).toBe(true);
    }
  });
});

describe('bridgeTokensForChain', () => {
  it('BNB offers BNB + USDT (18) + USDC (18) + WKC (18)', () => {
    const list = bridgeTokensForChain(bnb);
    const bySymbol = Object.fromEntries(list.map((t) => [t.symbol, t]));
    expect(bySymbol.BNB.address).toBe('');
    expect(bySymbol.BNB.decimals).toBe(18);
    expect(bySymbol.USDT.address).toBe('0x55d398326f99059fF775485246999027B3197955');
    expect(bySymbol.USDT.decimals).toBe(18);
    expect(bySymbol.USDC.address).toBe('0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d');
    expect(bySymbol.USDC.decimals).toBe(18);
    expect(bySymbol.WKC.address).toBe(WKC_BNB_ADDRESS);
    expect(bySymbol.WKC.decimals).toBe(18);
  });

  it('Arc native is the 6-decimal USDC gas asset, with USDC as the token', () => {
    const list = bridgeTokensForChain(arc);
    const native = list.find((t) => t.address === '');
    expect(native?.symbol).toBe('USDC');
    expect(native?.decimals).toBe(6);
    expect(list.some((t) => t.symbol === 'USDC' && t.address === '0x3600000000000000000000000000000000000000')).toBe(true);
    expect(list.some((t) => t.symbol === 'USDT')).toBe(false);
  });

  it('Plasma USDT slot holds USDT0 (6 decimals)', () => {
    const list = bridgeTokensForChain(plasma);
    const usdt = list.find((t) => t.symbol === 'USDT');
    expect(usdt?.address).toBe('0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb');
    expect(usdt?.name).toBe('USDT0');
    expect(usdt?.decimals).toBe(6);
  });

  it('imported tokens on the chain are included, others are not', () => {
    const list = bridgeTokensForChain(bnb, [
      { chainId: 'bnb', address: '0x1111111111111111111111111111111111111111', symbol: 'FOO', name: 'Foo', decimals: 9 },
      { chainId: 'base', address: '0x2222222222222222222222222222222222222222', symbol: 'BAR', name: 'Bar', decimals: 9 },
    ]);
    expect(list.some((t) => t.symbol === 'FOO')).toBe(true);
    expect(list.some((t) => t.symbol === 'BAR')).toBe(false);
  });
});

describe('supportedNormalBridgeChains', () => {
  it('serves all six EVM mainnets, including BNB — and never Solana or Pi', () => {
    const ids = supportedNormalBridgeChains(CHAINS).map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(['arc-mainnet', 'bnb', 'base', 'ethereum', 'polygon', 'plasma']));
    expect(ids).not.toContain('solana');
    expect(ids).not.toContain('pi');
  });

  it('excludes testnet and coming-soon chains', () => {
    const testnet = { ...bnb, id: 'bnb-testnet', testnet: true };
    const comingSoon = { ...getChain('base'), id: 'base-soon', comingSoon: true };
    const ids = supportedNormalBridgeChains([testnet, comingSoon] as never).map((c) => c.id);
    expect(ids).toEqual([]);
  });
});

describe('lifiTokenAddress', () => {
  it('Arc native maps to the 0x3600 precompile, other natives to the zero address', () => {
    expect(lifiTokenAddress(token('arc-mainnet', '', 'USDC', 6))).toBe(ARC_NATIVE_USDC_ADDRESS);
    expect(lifiTokenAddress(BNB_NATIVE)).toBe('0x0000000000000000000000000000000000000000');
    expect(lifiTokenAddress(USDT_BNB)).toBe(USDT_BNB.address);
  });
});

describe('parseLifiQuote', () => {
  it('parses a full quote: amounts, gas, fee, time, approval, tx', () => {
    const q = parseLifiQuote(quoteBody(), req());
    expect(q.tool).toBe('stargateV2');
    expect(q.toolName).toBe('Stargate');
    expect(q.fromChainId).toBe(56);
    expect(q.toChainId).toBe(8453);
    expect(q.fromAmountRaw).toBe(10n ** 18n);
    expect(q.toAmountRaw).toBe(999000000n);
    expect(q.toAmountMinRaw).toBe(994000000n);
    expect(q.gasCost?.symbol).toBe('BNB');
    expect(q.gasCost?.amountUsd).toBe(0.14);
    expect(q.feeUsd).toBe(0.5);
    expect(q.executionDurationSeconds).toBe(180);
    expect(q.approvalAddress).toBe(DIAMOND_BNB);
    expect(q.transactionRequest.to).toBe(DIAMOND_BNB);
    expect(q.transactionRequest.value).toBe(10n ** 18n);
    expect(q.transactionRequest.gasLimit).toBe(0x4c4b40n);
  });

  it('tolerates a quote with no fee or gas costs', () => {
    const body = quoteBody();
    (body.estimate as Record<string, unknown>).feeCosts = [];
    (body.estimate as Record<string, unknown>).gasCosts = [];
    const q = parseLifiQuote(body, req());
    expect(q.feeUsd).toBe(0);
    expect(q.gasCost).toBeNull();
  });

  it('rejects a quote with no usable receive amount', () => {
    const body = quoteBody();
    (body.estimate as Record<string, unknown>).toAmount = '0';
    expect(() => parseLifiQuote(body, req())).toThrow('No route is available');
  });

  it('rejects a quote with a malformed destination or data', () => {
    const badTo = quoteBody();
    (badTo.transactionRequest as Record<string, unknown>).to = 'not-an-address';
    expect(() => parseLifiQuote(badTo, req())).toThrow('No route is available');
    const badData = quoteBody();
    (badData.transactionRequest as Record<string, unknown>).data = '1234';
    expect(() => parseLifiQuote(badData, req())).toThrow('No route is available');
  });

  it('rejects a non-object body', () => {
    expect(() => parseLifiQuote(null, req())).toThrow('No route is available');
    expect(() => parseLifiQuote({ message: 'no route' }, req())).toThrow('No route is available');
  });
});

describe('getBridgeQuote (mocked fetch)', () => {
  it('calls /v1/quote with the chain ids, token addresses and raw amount', async () => {
    const fetchFn = mockFetch(quoteBody());
    const q = await getBridgeQuote(req(), fetchFn as never);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const url = String((fetchFn as jest.Mock).mock.calls[0][0]);
    expect(url).toContain('fromChain=56');
    expect(url).toContain('toChain=8453');
    expect(url).toContain(`fromAmount=${(10n ** 18n).toString()}`);
    expect(url).toContain(`fromAddress=${USER}`);
    expect(q.toAmountRaw).toBe(999000000n);
  });

  it('a non-OK response becomes a plain no-route error', async () => {
    const fetchFn = mockFetch({ message: 'no route' }, false);
    await expect(getBridgeQuote(req(), fetchFn as never)).rejects.toThrow('No route is available');
  });

  it('a network failure becomes a plain no-route error, never a raw fetch error', async () => {
    const fetchFn = jest.fn(async () => {
      throw new Error('fetch failed');
    });
    await expect(getBridgeQuote(req(), fetchFn as never)).rejects.toThrow('No route is available');
  });

  it('refuses a zero amount and a non-EVM destination before fetching', async () => {
    const fetchFn = mockFetch(quoteBody());
    await expect(getBridgeQuote(req({ fromAmountRaw: 0n }), fetchFn as never)).rejects.toThrow(
      'Enter an amount',
    );
    expect(fetchFn).not.toHaveBeenCalled();
    await expect(
      getBridgeQuote(req({ toChainId: 'solana' }), fetchFn as never),
    ).rejects.toThrow('cannot receive');
  });
});

describe('findFallbackQuote (mocked fetch)', () => {
  it('offers receiving USDT on the destination when the chosen pair has no route', async () => {
    const USDC_POLYGON = token('polygon', '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', 'USDC', 6);
    const fetchFn = jest.fn(async (url: string) => {
      const u = new URL(url);
      // Primary: BNB -> USDC on Polygon. Fallback: BNB -> USDT on Polygon.
      if (u.searchParams.get('toToken') === USDC_POLYGON.address) {
        return { ok: false, status: 400, json: async () => ({ message: 'no route' }) };
      }
      return { ok: true, status: 200, json: async () => quoteBody() };
    });
    const found = await findFallbackQuote(
      req({ toChainId: 'polygon', toToken: USDC_POLYGON }),
      fetchFn as never,
    );
    expect(found).not.toBeNull();
    expect(found?.label).toContain('Receive USDT on Polygon instead');
    expect(found?.quote.toToken.symbol).toBe('USDT');
  });

  it('returns null when no alternative pair works either', async () => {
    const fetchFn = mockFetch({ message: 'no route' }, false);
    await expect(findFallbackQuote(req(), fetchFn as never)).resolves.toBeNull();
  });
});

describe('executeBridge (mocked signer, no real chain)', () => {
  function signer() {
    const sent = { hash: '0x' + 'ab'.repeat(32), blockNumber: 123, wait: async () => ({ status: 1, hash: '0x' + 'ab'.repeat(32), blockNumber: 123 }) };
    const s = {
      getAddress: async () => USER,
      sendTransaction: jest.fn(async () => sent),
    };
    return { s: s as never, sent, sendTx: s.sendTransaction };
  }

  it('sends the quote tx to the diamond with the quote value and gas limit', async () => {
    const q: LifiQuote = {
      ...parseLifiQuote(quoteBody(), req()),
      approvalAddress: null, // native BNB: no approval leg
    };
    const { s, sendTx } = signer();
    const res = await executeBridge(s, q, { fromSymbol: 'BNB', amountInHuman: '1' });
    expect(sendTx).toHaveBeenCalledTimes(1);
    const tx = (sendTx as jest.Mock).mock.calls[0][0];
    expect(tx.to).toBe(DIAMOND_BNB);
    expect(tx.data).toBe('0x1234abcd');
    expect(tx.value).toBe(10n ** 18n);
    expect(tx.gasLimit).toBe(0x4c4b40n);
    expect(res.hash).toBe('0x' + 'ab'.repeat(32));
    expect(res.approveHash).toBeNull();
  });

  it('refuses a stale quote (older than 60s)', async () => {
    const q: LifiQuote = { ...parseLifiQuote(quoteBody(), req()), approvalAddress: null, quotedAt: Date.now() - 61_000 };
    const { s, sendTx } = signer();
    await expect(executeBridge(s, q)).rejects.toThrow('out of date');
    expect(sendTx).not.toHaveBeenCalled();
  });

  it('refuses a quote pointing at an unexpected contract', async () => {
    const body = quoteBody();
    (body.transactionRequest as Record<string, unknown>).to = '0x1111111111111111111111111111111111111111';
    const q: LifiQuote = { ...parseLifiQuote(body, req()), approvalAddress: null };
    const { s, sendTx } = signer();
    await expect(executeBridge(s, q)).rejects.toThrow('unexpected');
    expect(sendTx).not.toHaveBeenCalled();
  });

  it('refuses a quote for a different source chain', async () => {
    const q: LifiQuote = {
      ...parseLifiQuote(quoteBody(), req()),
      approvalAddress: null,
      fromChainId: 1,
    };
    const { s, sendTx } = signer();
    await expect(executeBridge(s, q)).rejects.toThrow('different chain');
    expect(sendTx).not.toHaveBeenCalled();
  });
});

describe('pollBridgeStatus (mocked fetch)', () => {
  it('returns DONE + COMPLETED with the receiving tx once the transfer lands', async () => {
    const fetchFn = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'DONE',
        substatus: 'COMPLETED',
        sending: { txHash: '0x' + 'aa'.repeat(32), chainId: 56 },
        receiving: { txHash: '0x' + 'bb'.repeat(32), chainId: 8453, amount: '999000000' },
      }),
    }));
    const r = await pollBridgeStatus({
      txHash: '0x' + 'aa'.repeat(32),
      bridge: 'stargateV2',
      fromChainId: 56,
      toChainId: 8453,
      fetchFn: fetchFn as never,
      pollIntervalMs: 1,
      timeoutMs: 1000,
    });
    expect(r.status).toBe('DONE');
    expect(r.substatus).toBe('COMPLETED');
    expect(r.receivingTxHash).toBe('0x' + 'bb'.repeat(32));
    expect(r.receivingAmountRaw).toBe(999000000n);
  });

  it('keeps polling through PENDING, then returns FAILED', async () => {
    let calls = 0;
    const fetchFn = jest.fn(async () => {
      calls += 1;
      return {
        ok: true,
        status: 200,
        json: async () =>
          calls < 3
            ? { status: 'PENDING' }
            : { status: 'FAILED', substatus: 'FAILED', receiving: { txHash: null, amount: null } },
      };
    });
    const r = await pollBridgeStatus({
      txHash: '0x' + 'aa'.repeat(32),
      bridge: 'stargateV2',
      fromChainId: 56,
      toChainId: 8453,
      fetchFn: fetchFn as never,
      pollIntervalMs: 1,
      timeoutMs: 5000,
    });
    expect(r.status).toBe('FAILED');
    expect(calls).toBe(3);
  });

  it('a fetch failure throws a plain retry message', async () => {
    const fetchFn = jest.fn(async () => {
      throw new Error('network down');
    });
    await expect(
      pollBridgeStatus({
        txHash: '0x' + 'aa'.repeat(32),
        bridge: 'stargateV2',
        fromChainId: 56,
        toChainId: 8453,
        fetchFn: fetchFn as never,
        pollIntervalMs: 1,
        timeoutMs: 1000,
      }),
    ).rejects.toThrow('Could not check whether your transfer arrived');
  });
});
