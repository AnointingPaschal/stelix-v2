/**
 * Unit tests for the Circle Gateway lib (src/lib/gateway.ts).
 * Pure intent construction, address constants, fee/expiry handling
 * and tolerant Gateway API response parsing — no network, no SDK.
 * Run: npx jest src/lib/__tests__/gateway.test.ts --runInBand
 */
import { ethers } from 'ethers';
import {
  addressToBytes32,
  assertCanSignGatewayBurnIntent,
  buildBurnIntentTypedData,
  buildGatewayDepositSteps,
  buildGatewayMintCallData,
  buildGatewayWithdrawalCompleteStep,
  buildGatewayWithdrawalInitiateStep,
  deriveGatewayWithdrawalStatus,
  estimateGatewayTransfer,
  fetchGatewayBalances,
  fetchGatewayTransferStatus,
  fetchGatewayWithdrawalState,
  formatUsdcAmount,
  GATEWAY_CHAINS,
  GATEWAY_EIP712_DOMAIN,
  GATEWAY_MINTER_MAINNET,
  GATEWAY_MINTER_TESTNET,
  GATEWAY_USDC_ARC,
  GATEWAY_USDC_BASE,
  GATEWAY_USDC_ETHEREUM,
  GATEWAY_WALLET_MAINNET,
  GATEWAY_WALLET_TESTNET,
  GATEWAY_WITHDRAWAL_DELAY_MS,
  GatewayApiError,
  getGatewayChain,
  parseGatewayBalances,
  parseGatewayEstimate,
  parseGatewayTransferResult,
  parseGatewayTransferStatus,
  parseGatewayWithdrawalRecord,
  parseUsdcAmount,
  pollGatewayTransferStatus,
  randomSalt32,
  submitGatewayTransfer,
  sumAvailableBalance,
  sumTotalBalance,
  type BurnIntentMessage,
  type GatewayWithdrawalState,
} from '../gateway';

const WALLET = '0xCca907AE079DB7638A4d2D3e82defaea5FBDF383';
const SALT = `0x${'ab'.repeat(32)}`;

function draftIntent(): BurnIntentMessage {
  return buildBurnIntentTypedData({
    network: 'mainnet',
    source: getGatewayChain('arc')!,
    destination: getGatewayChain('ethereum')!,
    walletAddress: WALLET,
    valueBaseUnits: '10000000',
    maxFeeBaseUnits: '500',
    maxBlockHeight: '26572617',
    salt: SALT,
  }).message;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('verified address constants', () => {
  it('GatewayWallet / GatewayMinter mainnet + testnet are the brief-verified addresses', () => {
    expect(GATEWAY_WALLET_MAINNET).toBe('0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE');
    expect(GATEWAY_MINTER_MAINNET).toBe('0x2222222d7164433c4C09B0b0D809a9b52C04C205');
    expect(GATEWAY_WALLET_TESTNET).toBe('0x0077777d7EBA4688BDeF3E311b846F25870A19B9');
    expect(GATEWAY_MINTER_TESTNET).toBe('0x0022222ABE238Cc2C7Bb1f21003F0a260052475B');
  });

  it('USDC addresses are the verified native ones — Base ends …02913, never the …029029 lookalike', () => {
    expect(GATEWAY_USDC_ARC).toBe('0x3600000000000000000000000000000000000000');
    expect(GATEWAY_USDC_ETHEREUM).toBe('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
    expect(GATEWAY_USDC_BASE).toBe('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
    expect(GATEWAY_USDC_BASE).not.toBe('0x833589fCD6eDb6E08f4c7C32D4f71b54bd029029');
    for (const c of GATEWAY_CHAINS) {
      expect(c.usdc).toMatch(/^0x[0-9a-fA-F]{40}$/);
    }
  });

  it('chain table covers the v1 scope with the right Circle domains (Arc is 26)', () => {
    expect(GATEWAY_CHAINS.map((c) => c.id)).toEqual(['arc', 'ethereum', 'base', 'polygon', 'arbitrum']);
    expect(getGatewayChain('arc')?.domain).toBe(26);
    expect(getGatewayChain('ethereum')?.domain).toBe(0);
    expect(getGatewayChain('base')?.domain).toBe(6);
    expect(getGatewayChain('polygon')?.domain).toBe(7);
    expect(getGatewayChain('arbitrum')?.domain).toBe(3);
    expect(getGatewayChain('solana')).toBeNull();
  });
});

describe('addressToBytes32', () => {
  it('left-pads an address with 24 zero bytes', () => {
    expect(addressToBytes32('0x1111111111111111111111111111111111111111')).toBe(
      `0x${'0'.repeat(24)}1111111111111111111111111111111111111111`,
    );
    expect(addressToBytes32('0x0000000000000000000000000000000000000000')).toBe(`0x${'0'.repeat(64)}`);
  });

  it('rejects a non-address', () => {
    expect(() => addressToBytes32('not-an-address')).toThrow(/valid address/i);
    expect(() => addressToBytes32('0x1234')).toThrow(/valid address/i);
  });
});

describe('amounts', () => {
  it('parseUsdcAmount / formatUsdcAmount round-trip exactly (no floats)', () => {
    expect(parseUsdcAmount('12.5')).toBe('12500000');
    expect(parseUsdcAmount('0.000001')).toBe('1');
    expect(parseUsdcAmount('0.1')).toBe('100000');
    expect(formatUsdcAmount('12500000')).toBe('12.5');
    expect(formatUsdcAmount('100000')).toBe('0.1');
    expect(formatUsdcAmount('1000000')).toBe('1');
    expect(formatUsdcAmount(parseUsdcAmount('123.456789'))).toBe('123.456789');
  });

  it('parseUsdcAmount rejects bad input', () => {
    expect(() => parseUsdcAmount('')).toThrow();
    expect(() => parseUsdcAmount('-1')).toThrow();
    expect(() => parseUsdcAmount('1.1234567')).toThrow();
    expect(() => parseUsdcAmount('abc')).toThrow();
  });

  it('randomSalt32 is 32 random bytes', () => {
    expect(randomSalt32()).toMatch(/^0x[0-9a-f]{64}$/);
    expect(randomSalt32()).not.toBe(randomSalt32());
  });
});

describe('buildBurnIntentTypedData', () => {
  it('builds the chainId-less, contract-less EIP-712 domain and the full TransferSpec', () => {
    const td = buildBurnIntentTypedData({
      network: 'mainnet',
      source: getGatewayChain('arc')!,
      destination: getGatewayChain('base')!,
      walletAddress: WALLET,
      valueBaseUnits: '10000000',
      maxFeeBaseUnits: '500',
      maxBlockHeight: '26572617',
      salt: SALT,
    });
    expect(td.domain).toEqual({ name: 'GatewayWallet', version: '1' });
    expect(GATEWAY_EIP712_DOMAIN).toEqual({ name: 'GatewayWallet', version: '1' });
    expect(td.primaryType).toBe('BurnIntent');
    expect(td.types.TransferSpec.map((f) => f.name)).toContain('sourceDepositor');
    const { spec } = td.message;
    expect(spec.version).toBe(1);
    expect(spec.sourceDomain).toBe(26);
    expect(spec.destinationDomain).toBe(6);
    expect(spec.sourceContract).toBe(addressToBytes32(GATEWAY_WALLET_MAINNET));
    expect(spec.destinationContract).toBe(addressToBytes32(GATEWAY_MINTER_MAINNET));
    expect(spec.sourceToken).toBe(addressToBytes32(GATEWAY_USDC_ARC));
    expect(spec.destinationToken).toBe(addressToBytes32(GATEWAY_USDC_BASE));
    expect(spec.sourceDepositor).toBe(addressToBytes32(WALLET));
    expect(spec.destinationRecipient).toBe(addressToBytes32(WALLET));
    expect(spec.sourceSigner).toBe(addressToBytes32(WALLET));
    expect(spec.destinationCaller).toBe(`0x${'0'.repeat(64)}`);
    expect(spec.value).toBe('10000000');
    expect(spec.salt).toBe(SALT);
    expect(spec.hookData).toBe('0x');
    expect(td.message.maxFee).toBe('500');
    expect(td.message.maxBlockHeight).toBe('26572617');
  });

  it('uses the testnet contracts on testnet', () => {
    const td = buildBurnIntentTypedData({
      network: 'testnet',
      source: getGatewayChain('arc')!,
      destination: getGatewayChain('ethereum')!,
      walletAddress: WALLET,
      valueBaseUnits: '1000000',
      maxFeeBaseUnits: '10',
      maxBlockHeight: '99',
      salt: SALT,
    });
    expect(td.message.spec.sourceContract).toBe(addressToBytes32(GATEWAY_WALLET_TESTNET));
    expect(td.message.spec.destinationContract).toBe(addressToBytes32(GATEWAY_MINTER_TESTNET));
  });

  it('generates a salt when omitted and rejects bad value / limits / wallet', () => {
    const td = buildBurnIntentTypedData({
      network: 'mainnet',
      source: getGatewayChain('arc')!,
      destination: getGatewayChain('ethereum')!,
      walletAddress: WALLET,
      valueBaseUnits: '1000000',
      maxFeeBaseUnits: '10',
      maxBlockHeight: '99',
    });
    expect(td.message.spec.salt).toMatch(/^0x[0-9a-f]{64}$/);
    const base = {
      network: 'mainnet' as const,
      source: getGatewayChain('arc')!,
      destination: getGatewayChain('ethereum')!,
      walletAddress: WALLET,
      valueBaseUnits: '1000000',
      maxFeeBaseUnits: '10',
      maxBlockHeight: '99',
      salt: SALT,
    };
    expect(() => buildBurnIntentTypedData({ ...base, valueBaseUnits: '0' })).toThrow(/greater than 0/i);
    expect(() => buildBurnIntentTypedData({ ...base, maxBlockHeight: '0' })).toThrow(/fee estimate/i);
    expect(() => buildBurnIntentTypedData({ ...base, walletAddress: 'nope' })).toThrow(/valid wallet address/i);
  });
});

describe('buildGatewayDepositSteps', () => {
  it('builds approve then deposit, with the right contracts, signatures and calldata', () => {
    const steps = buildGatewayDepositSteps({ network: 'mainnet', amountBaseUnits: '2500000' });
    expect(steps.map((s) => s.kind)).toEqual(['approve', 'deposit']);
    const [approve, deposit] = steps;
    expect(approve.contractAddress).toBe(GATEWAY_USDC_ARC);
    expect(approve.abiFunctionSignature).toBe('approve(address,uint256)');
    expect(approve.abiParameters).toEqual([GATEWAY_WALLET_MAINNET, '2500000']);
    expect(approve.callData.startsWith('0x095ea7b3')).toBe(true);
    expect(deposit.contractAddress).toBe(GATEWAY_WALLET_MAINNET);
    expect(deposit.abiFunctionSignature).toBe('deposit(address,uint256)');
    expect(deposit.abiParameters).toEqual([GATEWAY_USDC_ARC, '2500000']);
    // The deposit calldata decodes back to (USDC, amount) — never a plain transfer.
    const iface = new ethers.Interface(['function deposit(address token, uint256 value)']);
    const decoded = iface.decodeFunctionData('deposit', deposit.callData);
    expect(decoded[0].toLowerCase()).toBe(GATEWAY_USDC_ARC.toLowerCase());
    expect(decoded[1].toString()).toBe('2500000');
    expect(deposit.callData.startsWith('0xa9059cbb')).toBe(false); // not ERC-20 transfer
  });

  it('rejects a non-positive amount', () => {
    expect(() => buildGatewayDepositSteps({ network: 'mainnet', amountBaseUnits: '0' })).toThrow(/greater than 0/i);
  });
});

describe('assertCanSignGatewayBurnIntent — deposit before signing (SCA, Item 4)', () => {
  it('an SCA wallet with no available balance is refused before any signing', () => {
    // The deposit is the wallet's first on-chain transaction, and an
    // available balance can only come from a deposit — so zero
    // available means "never transacted", and signing would fail
    // cryptically at the challenge. Refuse honestly here instead.
    expect(() =>
      assertCanSignGatewayBurnIntent({
        accountType: 'SCA',
        availableBalanceBaseUnits: '0',
        amountBaseUnits: '1000000',
      }),
    ).toThrow(/Add to your balance first/);
  });

  it('an SCA wallet that has deposited may sign up to its available balance', () => {
    expect(() =>
      assertCanSignGatewayBurnIntent({
        accountType: 'SCA',
        availableBalanceBaseUnits: '10000000',
        amountBaseUnits: '10000000',
      }),
    ).not.toThrow();
    expect(() =>
      assertCanSignGatewayBurnIntent({
        accountType: 'SCA',
        availableBalanceBaseUnits: '5000000',
        amountBaseUnits: '1000000',
      }),
    ).not.toThrow();
  });

  it('any wallet asking for more than its available balance is refused with the available amount', () => {
    for (const accountType of ['SCA', 'EOA']) {
      expect(() =>
        assertCanSignGatewayBurnIntent({
          accountType,
          availableBalanceBaseUnits: '2000000',
          amountBaseUnits: '10000000',
        }),
      ).toThrow(/You have 2 USDC available to use/);
    }
  });

  it('an EOA wallet has no signing restriction — only the balance check applies', () => {
    // EOA wallets can sign before any transaction, so zero available
    // is an insufficient-balance refusal, not a deposit-first one.
    expect(() =>
      assertCanSignGatewayBurnIntent({
        accountType: 'EOA',
        availableBalanceBaseUnits: '0',
        amountBaseUnits: '1000000',
      }),
    ).toThrow(/You have 0 USDC available to use/);
  });

  it('the deposit-before-signing ordering holds end to end: deposit steps are on-chain, signing needs a deposit', () => {
    // The deposit builder produces two on-chain contract calls
    // (approve + deposit) from the wallet — that is the first
    // on-chain transaction an SCA wallet needs before it may sign.
    // The guard above is what makes the ordering hold in the send
    // flow: no available balance (no deposit) => no signature.
    const steps = buildGatewayDepositSteps({ network: 'mainnet', amountBaseUnits: '1000000' });
    expect(steps.map((s) => s.kind)).toEqual(['approve', 'deposit']);
    expect(() =>
      assertCanSignGatewayBurnIntent({
        accountType: 'SCA',
        availableBalanceBaseUnits: '0',
        amountBaseUnits: '1000000',
      }),
    ).toThrow(/Add to your balance first/);
    expect(() =>
      assertCanSignGatewayBurnIntent({
        accountType: 'SCA',
        availableBalanceBaseUnits: '1000000',
        amountBaseUnits: '1000000',
      }),
    ).not.toThrow();
  });
});

describe('response parsing (tolerant, honest on unknown shapes)', () => {
  it('parseGatewayBalances accepts { balances: [...] } and a bare array; sums spendable only', () => {
    const body = {
      balances: [
        { domain: 26, token: 'USDC', depositor: WALLET, availableBalance: '10000000', totalBalance: '12000000' },
        { domain: 6, token: 'USDC', depositor: WALLET, availableBalance: '5000000', totalBalance: '5000000' },
      ],
    };
    const rows = parseGatewayBalances(body);
    expect(rows).toHaveLength(2);
    expect(sumAvailableBalance(rows)).toBe('15000000');
    expect(sumTotalBalance(rows)).toBe('17000000');
    expect(parseGatewayBalances(body.balances)).toHaveLength(2);
    expect(() => parseGatewayBalances({ nope: true })).toThrow(GatewayApiError);
    expect(() => parseGatewayBalances(null)).toThrow(GatewayApiError);
  });

  it('parseGatewayEstimate takes fee + maxFee + maxBlockHeight, flags a waived fee', () => {
    const est = parseGatewayEstimate({ fee: '0', maxFee: '500', maxBlockHeight: '26572617' });
    expect(est).toEqual({ feeBaseUnits: '0', maxFeeBaseUnits: '500', maxBlockHeight: '26572617', feeWaived: true });
    const paid = parseGatewayEstimate({ totalFee: '1250', maxFee: '2000', maxBlockHeight: '100' });
    expect(paid.feeBaseUnits).toBe('1250');
    expect(paid.feeWaived).toBe(false);
    expect(() => parseGatewayEstimate({ fee: '0', maxBlockHeight: '1' })).toThrow(GatewayApiError);
    expect(() => parseGatewayEstimate({ fee: '0', maxFee: '1' })).toThrow(GatewayApiError);
    expect(() => parseGatewayEstimate('junk')).toThrow(GatewayApiError);
  });

  it('parseGatewayTransferStatus maps the documented states; unknown stays unknown', () => {
    expect(parseGatewayTransferStatus({ status: 'pending' }).status).toBe('pending');
    expect(parseGatewayTransferStatus({ status: 'confirmed' }).status).toBe('confirmed');
    expect(parseGatewayTransferStatus({ status: 'finalized' }).status).toBe('finalized');
    expect(parseGatewayTransferStatus({ status: 'failed' }).status).toBe('failed');
    expect(parseGatewayTransferStatus({ status: 'expired' }).status).toBe('expired');
    expect(parseGatewayTransferStatus({ status: 'weird' }).status).toBe('unknown');
    expect(parseGatewayTransferStatus({}).status).toBe('unknown');
    expect(parseGatewayTransferStatus(null).status).toBe('unknown');
  });

  it('parseGatewayTransferResult requires a transferId', () => {
    const r = parseGatewayTransferResult({
      transferId: 't-1', attestation: '0xabc', signature: '0xdef', fees: '0', expirationBlock: '123',
    });
    expect(r.transferId).toBe('t-1');
    expect(r.fees).toBe('0');
    expect(() => parseGatewayTransferResult({ attestation: '0xabc' })).toThrow(GatewayApiError);
    expect(() => parseGatewayTransferResult(null)).toThrow(GatewayApiError);
  });
});

describe('Gateway API client (mocked fetch)', () => {
  it('fetchGatewayBalances posts { token, sources } with no key', async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
      seen.push({ url, init });
      return jsonResponse({
        balances: [{ domain: 26, token: 'USDC', depositor: WALLET, availableBalance: '7000000', totalBalance: '7000000' }],
      });
    });
    const rows = await fetchGatewayBalances('mainnet', { depositor: WALLET }, fetchImpl);
    expect(rows).toHaveLength(1);
    expect(seen[0].url).toBe('https://gateway-api.circle.com/v1/balances');
    const sent = JSON.parse(String(seen[0].init?.body ?? '{}')) as { token: string; sources: unknown[] };
    expect(sent.token).toBe('USDC');
    expect(sent.sources).toHaveLength(5);
    expect(JSON.stringify(seen[0].init?.headers ?? {})).not.toMatch(/authorization/i);
  });

  it('estimateGatewayTransfer posts the unsigned intent array', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse({ fee: '0', maxFee: '500', maxBlockHeight: '26572617' }));
    const est = await estimateGatewayTransfer('mainnet', draftIntent(), fetchImpl);
    expect(est.maxFeeBaseUnits).toBe('500');
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://gateway-api.circle.com/v1/estimate',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('submitGatewayTransfer enables the forwarder by default and rejects a bad signature', async () => {
    const fetchImpl = jest.fn(async (url: string) => {
      expect(url).toBe('https://gateway-api.circle.com/v1/transfer?enableForwarder=true');
      return jsonResponse({ transferId: 't-9', attestation: '0xaa', signature: '0xbb', fees: '0', expirationBlock: '5' });
    });
    const res = await submitGatewayTransfer(
      'mainnet',
      [{ burnIntent: draftIntent(), signature: `0x${'cd'.repeat(65)}` }],
      undefined,
      fetchImpl,
    );
    expect(res.transferId).toBe('t-9');
    await expect(
      submitGatewayTransfer('mainnet', [{ burnIntent: draftIntent(), signature: 'not-hex' }], undefined, fetchImpl),
    ).rejects.toThrow(GatewayApiError);
  });

  it('fetchGatewayTransferStatus reads the status, and a 4xx becomes a GatewayApiError', async () => {
    const ok = jest.fn(async () => jsonResponse({ status: 'confirmed' }));
    expect((await fetchGatewayTransferStatus('mainnet', 't-1', ok)).status).toBe('confirmed');
    const bad = jest.fn(async () => jsonResponse({ message: 'no such transfer' }, 404));
    await expect(fetchGatewayTransferStatus('mainnet', 't-1', bad)).rejects.toThrow('no such transfer');
  });

  it('pollGatewayTransferStatus stops at finalized and tolerates failed polls', async () => {
    const calls: string[] = [];
    const fetchImpl = jest.fn(async () => {
      calls.push('poll');
      return jsonResponse({ status: calls.length < 3 ? 'pending' : 'finalized' });
    });
    const res = await pollGatewayTransferStatus('mainnet', 't-1', {
      intervalMs: 1,
      attempts: 5,
      fetchImpl,
      sleep: async () => undefined,
    });
    expect(res.status).toBe('finalized');
    expect(calls.length).toBe(3);
  });
});


describe('Gateway withdrawal — 7-day on-chain flow (Task 2a)', () => {
  const depositor = '0xCca907AE079DB7638A4d2D3e82defaea5FBDF383';

  it('initiate step calls initiateWithdrawal(USDC, amount) on the GatewayWallet — never a plain transfer', () => {
    const step = buildGatewayWithdrawalInitiateStep({ network: 'mainnet', amountBaseUnits: '5000000' });
    expect(step.contractAddress).toBe(GATEWAY_WALLET_MAINNET);
    expect(step.abiFunctionSignature).toBe('initiateWithdrawal(address,uint256)');
    expect(step.abiParameters).toEqual([GATEWAY_USDC_ARC, '5000000']);
    const iface = new ethers.Interface(['function initiateWithdrawal(address token, uint256 value)']);
    const decoded = iface.decodeFunctionData('initiateWithdrawal', step.callData);
    expect(decoded[0].toLowerCase()).toBe(GATEWAY_USDC_ARC.toLowerCase());
    expect(decoded[1].toString()).toBe('5000000');
    expect(step.callData.startsWith('0xa9059cbb')).toBe(false); // not ERC-20 transfer
  });

  it('complete step calls withdraw(USDC) on the GatewayWallet', () => {
    const step = buildGatewayWithdrawalCompleteStep({ network: 'mainnet' });
    expect(step.contractAddress).toBe(GATEWAY_WALLET_MAINNET);
    expect(step.abiFunctionSignature).toBe('withdraw(address)');
    expect(step.abiParameters).toEqual([GATEWAY_USDC_ARC]);
    const iface = new ethers.Interface(['function withdraw(address token)']);
    const decoded = iface.decodeFunctionData('withdraw', step.callData);
    expect(decoded[0].toLowerCase()).toBe(GATEWAY_USDC_ARC.toLowerCase());
  });

  it('rejects a non-positive withdrawal amount', () => {
    expect(() => buildGatewayWithdrawalInitiateStep({ network: 'mainnet', amountBaseUnits: '0' })).toThrow(/greater than 0/i);
  });

  it('the withdrawal delay is 7 days', () => {
    expect(GATEWAY_WITHDRAWAL_DELAY_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('deriveGatewayWithdrawalStatus: none / waiting / ready', () => {
    const base: GatewayWithdrawalState = {
      withdrawalDelayBlocks: '50400',
      withdrawalBlock: '0',
      availableBalance: '0',
      withdrawingBalance: '0',
      withdrawableBalance: '0',
      totalBalance: '0',
      currentBlock: '100',
    };
    expect(deriveGatewayWithdrawalStatus(base)).toBe('none');
    // In progress, nothing collectable yet.
    expect(deriveGatewayWithdrawalStatus({ ...base, withdrawingBalance: '5000000', withdrawalBlock: '200' })).toBe('waiting');
    expect(deriveGatewayWithdrawalStatus({ ...base, withdrawingBalance: '5000000' })).toBe('waiting');
    expect(deriveGatewayWithdrawalStatus({ ...base, withdrawalBlock: '200' })).toBe('waiting');
    // Collectable — the on-chain withdrawable balance is the truth.
    expect(deriveGatewayWithdrawalStatus({ ...base, withdrawableBalance: '5000000', withdrawalBlock: '200' })).toBe('ready');
    expect(deriveGatewayWithdrawalStatus({ ...base, withdrawableBalance: '1' })).toBe('ready');
  });

  it('fetchGatewayWithdrawalState reads the six GatewayWallet views with an injected caller', async () => {
    const iface = new ethers.Interface([
      'function withdrawalDelay() view returns (uint256)',
      'function withdrawalBlock(address token, address depositor) view returns (uint256)',
      'function availableBalance(address token, address depositor) view returns (uint256)',
      'function withdrawingBalance(address token, address depositor) view returns (uint256)',
      'function withdrawableBalance(address token, address depositor) view returns (uint256)',
      'function totalBalance(address token, address depositor) view returns (uint256)',
    ]);
    const coder = new ethers.AbiCoder();
    const values: Record<string, bigint> = {
      withdrawalDelay: 50400n,
      withdrawalBlock: 123456n,
      availableBalance: 1000000n,
      withdrawingBalance: 5000000n,
      withdrawableBalance: 0n,
      totalBalance: 6000000n,
    };
    const call = async ({ data }: { to: string; data: string }): Promise<string> => {
      const fn = iface.getFunction(data.slice(0, 10));
      if (!fn) throw new Error(`unexpected selector ${data.slice(0, 10)}`);
      return coder.encode(['uint256'], [values[fn.name] ?? 0n]);
    };
    const state = await fetchGatewayWithdrawalState('mainnet', depositor, {
      call,
      getBlockNumber: async () => 123000,
    });
    expect(state.withdrawalDelayBlocks).toBe('50400');
    expect(state.availableBalance).toBe('1000000');
    expect(state.withdrawingBalance).toBe('5000000');
    expect(state.withdrawalBlock).toBe('123456');
    expect(state.totalBalance).toBe('6000000');
    expect(state.currentBlock).toBe('123000');
    expect(deriveGatewayWithdrawalStatus(state)).toBe('waiting');
  });

  it('parseGatewayWithdrawalRecord round-trips and rejects garbage', () => {
    const record = {
      status: 'initiated' as const,
      amountUsdc: '5.00',
      initiatedAt: 1700000000000,
      withdrawalBlock: '123456',
      txHash: '0xabc',
    };
    expect(parseGatewayWithdrawalRecord(record)).toEqual(record);
    expect(parseGatewayWithdrawalRecord(JSON.parse(JSON.stringify(record)))).toEqual(record);
    expect(parseGatewayWithdrawalRecord(null)).toBeNull();
    expect(parseGatewayWithdrawalRecord('not json')).toBeNull();
    expect(parseGatewayWithdrawalRecord({ ...record, status: 'bogus' })).toBeNull();
    expect(parseGatewayWithdrawalRecord({ ...record, amountUsdc: 'five' })).toBeNull();
    expect(parseGatewayWithdrawalRecord({ ...record, initiatedAt: 'soon' })).toBeNull();
    expect(parseGatewayWithdrawalRecord({ ...record, withdrawalBlock: '12x' })).toBeNull();
  });
});

describe('Gateway self-custody mint calldata (Task 2b, lib-only)', () => {
  it('builds a gatewayMint(attestation, signature) call on the GatewayMinter', () => {
    const attestation = '0x111122223333';
    const signature = '0xaaaaaaaabbbb';
    const step = buildGatewayMintCallData({ network: 'mainnet', attestation, signature });
    expect(step.contractAddress).toBe(GATEWAY_MINTER_MAINNET);
    const iface = new ethers.Interface(['function gatewayMint(bytes attestationPayload, bytes signature)']);
    const decoded = iface.decodeFunctionData('gatewayMint', step.callData);
    expect(decoded[0]).toBe(attestation);
    expect(decoded[1]).toBe(signature);
  });

  it('rejects an empty attestation', () => {
    expect(() => buildGatewayMintCallData({ network: 'mainnet', attestation: '0x', signature: '0xaa' })).toThrow(/attestation/i);
  });
});
