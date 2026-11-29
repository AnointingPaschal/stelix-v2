/**
 * Swap declutter + separate auth modal + signing fix (2026-11-29).
 *
 * A. Swap screen + confirm modal show only the essentials (you pay /
 *    receive, value, network fee); the rest sits behind a Details
 *    expander. The auto-sell-fee row, quote-source row and router
 *    address row are gone — and so is every contract address from
 *    every confirm modal.
 * B. Authentication lives in its own modal (AuthModal) — no password
 *    field inside the confirm modal, no red signing error there.
 * C. Signing actually completes: fee estimation falls back to a gas
 *    budget instead of failing on the missing router allowance, the
 *    swap re-fetches a fresh quote at sign time, reverted receipts are
 *    reported as failures (not successes), and a failure after the
 *    broadcast never masquerades as a failed signing. Every error the
 *    user sees is plain language, never red, never raw.
 *
 * Pure helpers + mocked signer/provider end-to-end runs + source
 * checks, following the no-placeholder test pattern.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ethers } from 'ethers';

jest.mock('../balances', () => ({
  getProvider: jest.fn(),
  ERC20_MIN_ABI: [
    'function balanceOf(address owner) view returns (uint256)',
    'function decimals() view returns (uint8)',
    'function symbol() view returns (string)',
    'function name() view returns (string)',
  ] as const,
}));
import { getProvider } from '../balances';

import { assertReceiptOk, classifySignError } from '../signing';
import {
  estimateSwapFee,
  executeSwap,
  PANCAKESWAP_V2_ROUTER,
  WBNB_ADDRESS,
  type SwapQuote,
} from '../swap';
import { estimateSendFee, sendToken, type SendRequest } from '../send';
import {
  claimMaturedOnChain,
  createLockOnChain,
  executeBreakOnChain,
  requestBreakOnChain,
} from '../vault';
import { VAULT_ADDRESSES } from '../chains';
import {
  burnUsdc,
  CCTP_CHAINS,
  CCTP_FINALITY_STANDARD,
  mintUsdc,
  transferUsdc,
} from '../cctp';

const SRC = path.resolve(__dirname, '..', '..');
const read = (rel: string): string => fs.readFileSync(path.join(SRC, rel), 'utf8');

const FROM = '0x1111111111111111111111111111111111111111';
const TO = '0x2222222222222222222222222222222222222222';
const USDT_BNB = '0x55d398326f99059fF775485246999027B3197955';
const WBNB = WBNB_ADDRESS;
const FAKE_HASH = `0x${'cd'.repeat(32)}`;

function makeQuote(over: Partial<SwapQuote> = {}): SwapQuote {
  return {
    chainId: 'bnb',
    fromTokenAddress: WBNB,
    toTokenAddress: USDT_BNB,
    amountIn: ethers.parseEther('0.1').toString(),
    amountOut: '60000000',
    amountOutHuman: 60,
    minReceive: '59100000',
    minReceiveHuman: 59.1,
    priceImpactBps: null,
    slippageBps: 150,
    source: 'pancakeswap',
    quotedAt: Date.now(),
    ...over,
  };
}

/** Fake signer whose broadcast txs resolve with the given receipt status. */
function makeSwapSigner(opts: { allowance?: bigint; receiptStatus?: number; approveStatus?: number } = {}) {
  const sent: Record<string, unknown>[] = [];
  const allowance = opts.allowance ?? ethers.MaxUint256;
  const receiptStatus = opts.receiptStatus ?? 1;
  const approveStatus = opts.approveStatus ?? 1;
  let sendCount = 0;
  // ethers v6 routes tx.wait() through provider.getTransactionReceipt
  // — the mock tx's own wait() is never called. So the receipt status
  // lives here: the first receipt lookup is the approve (when one is
  // needed), the rest are the swap itself.
  let receiptCalls = 0;
  const provider = {
    getTransactionReceipt: async (hash: string) => {
      receiptCalls += 1;
      const needsApprove = allowance < BigInt(makeQuote().amountIn);
      const status = needsApprove && receiptCalls === 1 ? approveStatus : receiptStatus;
      return {
        hash,
        blockNumber: 456,
        blockHash: `0x${'00'.repeat(32)}`,
        index: 0,
        from: FROM,
        to: PANCAKESWAP_V2_ROUTER,
        contractAddress: null,
        gasUsed: 100_000n,
        cumulativeGasUsed: 100_000n,
        gasPrice: 1_000_000_000n,
        status,
        logs: [],
        type: 2,
      };
    },
    call: async (tx: { data?: string }) => {
      // allowance(address,address) selector 0xdd62ed3e
      if (tx.data?.startsWith('0xdd62ed3e')) {
        return ethers.AbiCoder.defaultAbiCoder().encode(['uint256'], [allowance]);
      }
      return '0x';
    },
  };
  const signer = {
    getAddress: async () => FROM,
    provider,
    call: async (tx: { data?: string }) => provider.call(tx),
    sendTransaction: async (tx: Record<string, unknown>) => {
      sendCount += 1;
      sent.push(tx);
      // First send is the approve when one is needed; the rest are swaps.
      const status = sendCount === 1 && allowance < BigInt(makeQuote().amountIn) ? approveStatus : receiptStatus;
      return { hash: FAKE_HASH, wait: async () => ({ hash: FAKE_HASH, blockNumber: 456, status }) };
    },
  };
  return { signer: signer as never, sent };
}

describe('classifySignError — plain language, never raw, never red', () => {
  it('wrong password', () => {
    expect(classifySignError(new Error('Wrong password — wallet could not be unlocked.'))).toBe(
      'Wrong password — nothing was sent. Try again.',
    );
  });

  it('stale / out-of-date quote', () => {
    expect(classifySignError(new Error('This quote is stale (older than 5 minutes).'))).toBe(
      'This quote is out of date — get a fresh quote and try again. Nothing was sent.',
    );
  });

  it('insufficient balance for amount + gas', () => {
    expect(classifySignError(new Error('Insufficient balance for the amount plus the network fee.'))).toBe(
      'Not enough balance to cover this and the network fee. Nothing was sent.',
    );
  });

  it('network unreachable', () => {
    expect(classifySignError(new Error('fetch failed: network timeout'))).toBe(
      'The network could not be reached. Nothing was sent. Try again.',
    );
  });

  it('unavailable on this network', () => {
    expect(classifySignError(new Error('Swap execution is unavailable on this chain.'))).toBe(
      'This is not available on this network right now. Nothing was sent.',
    );
  });

  it('our own plain "did not go through" messages pass through unchanged', () => {
    expect(classifySignError(new Error('The swap did not go through — nothing was swapped. Try again.'))).toBe(
      'The swap did not go through — nothing was swapped. Try again.',
    );
  });

  it('anything unrecognised becomes the generic retry message — never the raw text', () => {
    const raw = new Error('CALL_EXCEPTION 0x10ED43C718714eb63d5aA57B78B54704E256024E revert 0x1234');
    const msg = classifySignError(raw);
    expect(msg).toBe('Something went wrong — nothing was sent. Try again.');
    expect(msg).not.toContain('0x10ED43');
    expect(msg).not.toContain('CALL_EXCEPTION');
  });
});

describe('assertReceiptOk', () => {
  it('throws only on an explicit status of 0', () => {
    expect(() => assertReceiptOk({ status: 0 }, 'The swap did not go through.')).toThrow(
      'The swap did not go through.',
    );
    expect(() => assertReceiptOk({ status: 1 }, 'x')).not.toThrow();
    expect(() => assertReceiptOk(null, 'x')).not.toThrow();
    expect(() => assertReceiptOk({}, 'x')).not.toThrow();
  });
});

describe('estimateSwapFee — the allowance-revert root cause', () => {
  const mockGetProvider = getProvider as jest.Mock;

  beforeEach(() => {
    mockGetProvider.mockReset();
  });

  it('falls back to a gas budget when the live estimate reverts (token-in, no allowance yet)', async () => {
    mockGetProvider.mockReturnValue({
      estimateGas: async () => {
        throw new Error('execution reverted: allowance too low');
      },
      getFeeData: async () => ({ gasPrice: 1_000_000_000n, maxFeePerGas: null }),
      getAddress: async () => FROM,
      call: async () => '0x',
    });
    const quote = makeQuote({ fromTokenAddress: USDT_BNB, toTokenAddress: '' });
    const est = await estimateSwapFee(quote, FROM, null);
    expect(est).not.toBeNull();
    expect(est!.fallback).toBe(true);
    // 310,000 gas budget (approve + swap) × 1 gwei.
    expect(est!.gasLimit).toBe(310_000n);
    expect(est!.feeNative).toBe('0.00031');
  });

  it('uses the live estimate when the RPC can simulate it', async () => {
    mockGetProvider.mockReturnValue({
      estimateGas: async () => 200_000n,
      getFeeData: async () => ({ gasPrice: 1_000_000_000n, maxFeePerGas: null }),
      getAddress: async () => FROM,
      call: async () => '0x',
    });
    const quote = makeQuote({ fromTokenAddress: '' });
    const est = await estimateSwapFee(quote, FROM, null);
    expect(est).not.toBeNull();
    expect(est!.fallback).toBe(false);
    expect(est!.gasLimit).toBe(200_000n);
    expect(est!.feeNative).toBe('0.0002');
  });

  it('returns null only when even a gas price cannot be had', async () => {
    mockGetProvider.mockReturnValue({
      estimateGas: async () => 200_000n,
      getFeeData: async () => {
        throw new Error('RPC down');
      },
      getAddress: async () => FROM,
      call: async () => '0x',
    });
    const est = await estimateSwapFee(makeQuote({ fromTokenAddress: '' }), FROM, null);
    expect(est).toBeNull();
  });
});

describe('executeSwap end-to-end (mocked signer)', () => {
  it('swaps BNB -> USDT: signs, broadcasts, confirms', async () => {
    const { signer, sent } = makeSwapSigner();
    const res = await executeSwap(signer, makeQuote({ fromTokenAddress: '' }));
    expect(res.hash).toBe(FAKE_HASH);
    expect(res.blockNumber).toBe(456);
    expect(sent).toHaveLength(1);
  });

  it('swaps USDT -> BNB: approves first, then swaps (the approve tx type)', async () => {
    const { signer, sent } = makeSwapSigner({ allowance: 0n });
    const res = await executeSwap(signer, makeQuote({ fromTokenAddress: USDT_BNB, toTokenAddress: '' }));
    expect(res.hash).toBe(FAKE_HASH);
    expect(res.approveHash).toBe(FAKE_HASH);
    expect(sent).toHaveLength(2);
  });

  it('a reverted swap receipt is a failure, not a success', async () => {
    const { signer } = makeSwapSigner({ receiptStatus: 0 });
    await expect(executeSwap(signer, makeQuote({ fromTokenAddress: '' }))).rejects.toThrow(
      'The swap did not go through — nothing was swapped. Try again.',
    );
  });

  it('a reverted approve receipt stops the swap before it is attempted', async () => {
    const { signer, sent } = makeSwapSigner({ allowance: 0n, approveStatus: 0 });
    await expect(
      executeSwap(signer, makeQuote({ fromTokenAddress: USDT_BNB, toTokenAddress: '' })),
    ).rejects.toThrow('The approval did not go through — nothing was swapped. Try again.');
    expect(sent).toHaveLength(1); // approve only — no swap was attempted
  });
});

describe('send end-to-end (mocked signer/provider)', () => {
  const TO_ADDR = TO;
  const TOKEN = '0x3333333333333333333333333333333333333333';

  function makeSendProvider(tokenBalance: bigint, opts: { estimateThrows?: boolean; waitStatus?: number } = {}) {
    return {
      getBalance: async () => ethers.parseEther('10'),
      estimateGas: async () => {
        if (opts.estimateThrows) throw new Error('execution reverted');
        return 21_000n;
      },
      getFeeData: async () => ({ gasPrice: 1_000_000_000n, maxFeePerGas: null, maxPriorityFeePerGas: null }),
      call: async (tx: { data?: string }) => {
        if (tx.data?.startsWith('0x70a08231')) {
          return ethers.AbiCoder.defaultAbiCoder().encode(['uint256'], [tokenBalance]);
        }
        return '0x';
      },
    };
  }

  function makeSendSigner(provider: ReturnType<typeof makeSendProvider>, waitStatus = 1) {
    const sent: Record<string, unknown>[] = [];
    const signer = {
      getAddress: async () => FROM,
      provider,
      sendTransaction: async (tx: Record<string, unknown>) => {
        sent.push(tx);
        return { hash: FAKE_HASH, wait: async () => ({ hash: FAKE_HASH, blockNumber: 123, status: waitStatus }) };
      },
    };
    return { signer: signer as never, sent };
  }

  const nativeReq: SendRequest = {
    chainId: 'bnb',
    tokenAddress: '',
    tokenSymbol: 'BNB',
    tokenDecimals: 18,
    to: TO_ADDR,
    amount: 0.5,
  };

  it('estimateSendFee falls back to a gas budget instead of failing', async () => {
    const est = await estimateSendFee(nativeReq, FROM, 1, makeSendProvider(0n, { estimateThrows: true }) as never);
    expect(est.fallback).toBe(true);
    expect(est.gasLimit).toBe(21_000n);
    expect(est.feeNative).toBe('0.000021');
  });

  it('sends native value: signs, broadcasts, confirms', async () => {
    const { signer, sent } = makeSendSigner(makeSendProvider(0n));
    const res = await sendToken(signer, nativeReq);
    expect(res.hash).toBe(FAKE_HASH);
    expect(res.blockNumber).toBe(123);
    expect(sent).toHaveLength(1);
  });

  it('a reverted send receipt is a failure, not a success', async () => {
    const { signer } = makeSendSigner(makeSendProvider(0n), 0);
    await expect(sendToken(signer, nativeReq)).rejects.toThrow(
      'The send did not go through — nothing was sent. Try again.',
    );
  });
});

describe('lock / claim / break end-to-end (mocked signer + mock vault)', () => {
  const MOCK_VAULT = '0x7777777777777777777777777777777777777777';
  const MOCK_TOKEN = '0x8888888888888888888888888888888888888888';
  const MOCK_STABLE = '0x9999999999999999999999999999999999999999';
  const NOW = Date.now();

  beforeEach(() => {
    VAULT_ADDRESSES['bnb'] = MOCK_VAULT;
  });
  afterEach(() => {
    VAULT_ADDRESSES['bnb'] = null;
  });

  function makeVaultSigner(waitStatus = 1) {
    const sent: { to: string; data: string }[] = [];
    const signer = {
      getAddress: async () => FROM,
      // ethers v6 routes tx.wait() through provider.getTransactionReceipt
      // — the mock tx's own wait() is never called. The receipt status
      // lives here.
      provider: {
        call: async () => '0x',
        getTransactionReceipt: async (hash: string) => ({
          hash,
          blockNumber: 789,
          status: waitStatus,
          logs: [],
        }),
      },
      call: async () => '0x',
      sendTransaction: async (tx: { to: string; data: string }) => {
        sent.push(tx);
        return { hash: FAKE_HASH, wait: async () => ({ hash: FAKE_HASH, blockNumber: 789, status: waitStatus, logs: [] }) };
      },
    };
    return { signer: signer as never, sent };
  }

  const params = {
    chainId: 'bnb',
    tokenAddress: MOCK_TOKEN,
    tokenDecimals: 18,
    stablecoinAddress: MOCK_STABLE,
    amount: 100,
    unlockTime: NOW + 30 * 86_400_000,
    entryPriceUsd: 0.02,
    ladder: [{ multiple: 2, percent: 100 }],
    trailingStopBps: null,
    breakMode: 'penalty' as const,
    penaltyBps: 500,
    autoSell: true,
    slippageBps: 150,
    minReceiveUsd: 0,
  };

  it('createLock: approves the vault, then creates the lock and confirms', async () => {
    const { signer, sent } = makeVaultSigner();
    const res = await createLockOnChain(signer, params);
    expect(res.txHash).toBe(FAKE_HASH);
    expect(sent).toHaveLength(2);
    expect(sent[0].to).toBe(MOCK_TOKEN); // approve
    expect(sent[1].to).toBe(MOCK_VAULT); // createLock
  });

  it('claim, request-break and execute-break each sign, broadcast and confirm', async () => {
    const { signer, sent } = makeVaultSigner();
    expect(await claimMaturedOnChain(signer, 'bnb', 3)).toBe(FAKE_HASH);
    expect(await requestBreakOnChain(signer, 'bnb', 3)).toBe(FAKE_HASH);
    expect(await executeBreakOnChain(signer, 'bnb', 3)).toBe(FAKE_HASH);
    expect(sent).toHaveLength(3);
    expect(sent.map((s) => s.to)).toEqual([MOCK_VAULT, MOCK_VAULT, MOCK_VAULT]);
  });

  it('a reverted claim receipt is a failure, not a success', async () => {
    const { signer } = makeVaultSigner(0);
    await expect(claimMaturedOnChain(signer, 'bnb', 3)).rejects.toThrow(
      'That did not go through — nothing changed. Try again.',
    );
  });
});

describe('bridge burn / collect end-to-end (mocked signer)', () => {
  function makeBridgeSigner(waitStatus = 1) {
    const sent: { to: string; data: string }[] = [];
    const signer = {
      getAddress: async () => FROM,
      // ethers v6 routes tx.wait() through provider.getTransactionReceipt
      // — without a provider on the signer, wait() throws before the
      // receipt is ever read. The receipt status lives here.
      provider: {
        // The receipt needs the full shape: ethers builds a
        // TransactionReceipt from it, which reads logs (and the gas
        // fields) — a bare { hash, blockNumber, status } throws
        // inside wait() before the status is ever checked.
        getTransactionReceipt: async (hash: string) => ({
          hash,
          blockNumber: 999,
          blockHash: `0x${'00'.repeat(32)}`,
          index: 0,
          from: FROM,
          to: CCTP_CHAINS.ethereum.usdcAddress,
          contractAddress: null,
          gasUsed: 100_000n,
          cumulativeGasUsed: 100_000n,
          gasPrice: 1_000_000_000n,
          status: waitStatus,
          logs: [],
          type: 2,
        }),
      },
      sendTransaction: async (tx: { to: string; data: string }) => {
        sent.push(tx);
        return { hash: FAKE_HASH, wait: async () => ({ hash: FAKE_HASH, blockNumber: 999, status: waitStatus }) };
      },
    };
    return { signer: signer as never, sent };
  }

  it('burnUsdc signs, broadcasts and confirms', async () => {
    const { signer, sent } = makeBridgeSigner();
    const res = await burnUsdc(signer, 'ethereum', {
      amountRaw: 10_000000n,
      destinationDomain: CCTP_CHAINS.base.domain,
      mintRecipient: FROM,
      burnToken: CCTP_CHAINS.ethereum.usdcAddress,
      maxFee: 0n,
      minFinalityThreshold: CCTP_FINALITY_STANDARD,
    });
    expect(res.hash).toBe(FAKE_HASH);
    expect(res.blockNumber).toBe(999);
    expect(sent).toHaveLength(1);
  });

  it('mintUsdc signs, broadcasts and confirms', async () => {
    const { signer, sent } = makeBridgeSigner();
    const res = await mintUsdc(signer, 'base', '0x1234', '0x5678');
    expect(res.hash).toBe(FAKE_HASH);
    expect(sent).toHaveLength(1);
  });

  it('transferUsdc (bridge fee leg) signs, broadcasts and confirms', async () => {
    const { signer, sent } = makeBridgeSigner();
    const hash = await transferUsdc(signer, 'ethereum', TO, 1_000000n);
    expect(hash).toBe(FAKE_HASH);
    expect(sent).toHaveLength(1);
  });

  it('a reverted burn receipt is a failure, not a success', async () => {
    const { signer } = makeBridgeSigner(0);
    await expect(
      burnUsdc(signer, 'ethereum', {
        amountRaw: 10_000000n,
        destinationDomain: CCTP_CHAINS.base.domain,
        mintRecipient: FROM,
        burnToken: CCTP_CHAINS.ethereum.usdcAddress,
        maxFee: 0n,
        minFinalityThreshold: CCTP_FINALITY_STANDARD,
      }),
    ).rejects.toThrow('The bridge step did not go through — nothing was bridged. Try again.');
  });

  it('a reverted fee-transfer receipt is a failure, not a success', async () => {
    const { signer } = makeBridgeSigner(0);
    await expect(transferUsdc(signer, 'ethereum', TO, 1_000000n)).rejects.toThrow(
      'That did not go through — nothing changed. Try again.',
    );
  });
});

describe('A. declutter — essentials visible, rest behind Details, clutter gone', () => {
  const swap = () => read('app/(tabs)/swap.tsx');

  it('the swap screen shows no auto-sell-fee row, no quote-source row, no protocol name, no router address', () => {
    const text = swap();
    expect(text).not.toContain('auto-sell fee');
    expect(text).not.toContain('Quote source');
    expect(text).not.toContain('Live · PancakeSwap');
    expect(text).not.toContain('PancakeSwap');
    expect(text).not.toContain('0x10ED43');
    expect(text).not.toContain('PANCAKESWAP_V2_ROUTER');
  });

  it('the swap quote card keeps Value + Network fee visible and puts the rest behind a collapsed Details expander', () => {
    const text = swap();
    expect(text).toContain("label=\"Value\"");
    expect(text).toContain("label=\"Network fee (est.)\"");
    expect(text).toContain('Details');
    expect(text).toContain('detailsOpen');
    expect(text).toContain('useState(false)');
    expect(text).toContain("label=\"Route\"");
    expect(text).toContain("label=\"Rate\"");
    expect(text).toContain("label=\"Price impact\"");
    expect(text).toContain("label=\"Minimum received\"");
    expect(text).toContain("label=\"Slippage\"");
  });

  it('the swap confirm request keeps the essentials and puts the rest in details, with no router address', () => {
    const text = swap();
    expect(text).not.toContain('toAddress:');
    expect(text).not.toContain('toLabel:');
    expect(text).toContain("label: 'You pay'");
    expect(text).toContain("label: 'You receive (est.)'");
    expect(text).toContain("label: 'Network fee (est.)'");
    expect(text).toContain('details: [');
  });

  it('no confirm flow shows a contract address as its destination', () => {
    for (const f of [
      'app/(tabs)/swap.tsx',
      'app/token/[symbol].tsx',
      'app/vault/[id].tsx',
      'app/(tabs)/bridge.tsx',
      'app/add-liquidity.tsx',
    ]) {
      expect(read(f)).not.toContain('toAddress:');
    }
    // Send keeps its recipient — a real person the user typed, not a contract.
    expect(read('app/send.tsx')).toContain('toAddress: to,');
    expect(read('app/add-liquidity.tsx')).not.toContain('0x39654A85A4C05127f5Fd6ED22CAeC077A0fB1377');
  });

  it('every confirm flow splits essentials from Details', () => {
    for (const f of [
      'app/send.tsx',
      'app/token/[symbol].tsx',
      'app/vault/[id].tsx',
      'app/(tabs)/bridge.tsx',
      'app/add-liquidity.tsx',
    ]) {
      expect(read(f)).toContain('details');
    }
    // Send's gas limit moved out of the essentials into Details, and a
    // fee the RPC will not estimate no longer blocks the review.
    expect(read('app/send.tsx')).not.toContain('Could not estimate the network fee. Try again.');
  });

  it('the swap selectors show each token logo, with a plain neutral circle when there is no logo', () => {
    expect(swap().split('fallback="plain"').length - 1).toBeGreaterThanOrEqual(3);
    const logo = read('components/TokenLogo.tsx');
    expect(logo).toContain("fallback === 'plain'");
    expect(logo).toContain('logo unavailable');
    // The plain fallback is a bare circle — no letter standing in for
    // a logo, and a broken remote image still falls back instead of
    // showing as a blank or broken image.
    expect(logo).toContain('onError');
  });
});

describe('B. separate auth modal', () => {
  const modal = () => read('components/SignTransactionModal.tsx');
  const auth = () => read('components/AuthModal.tsx');

  it('the confirm modal holds no password field and no signing error', () => {
    const text = modal();
    expect(text).not.toContain('<TextInput');
    expect(text).not.toContain('placeholder="Session password"');
    expect(text).not.toContain('Signing failed');
    expect(text).not.toContain('Enter your password once to enable fingerprint signing');
    expect(text).toContain('<AuthModal');
  });

  it('the confirm modal shows the essentials and the rest behind a collapsed Details expander', () => {
    const text = modal();
    expect(text).toContain('Details');
    expect(text).toContain('detailsOpen');
    expect(text).toContain('setDetailsOpen');
    expect(text).toContain('request?.details');
  });

  it('the auth modal is its own BottomSheet with the password field and a plain non-red failure message', () => {
    const text = auth();
    expect(text).toContain('<BottomSheet');
    expect(text).not.toContain('<Modal');
    expect(text).not.toContain('<ScrollView');
    expect(text).toContain('returnKeyType="go"');
    expect(text).toContain("Authentication didn't work. Try again.");
    expect(text).not.toContain('COLORS.red');
    expect(text).not.toContain('Signing failed');
    // A failed sign reopens it with the plain error and a retry.
    expect(text).toContain('error?: string | null');
    expect(text).toContain('onAuthenticated');
  });
});
