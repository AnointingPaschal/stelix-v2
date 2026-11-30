import { describe, expect, it } from 'vitest'
import {
  buildCircleChallengeRequest,
  CIRCLE_GAS_STATION,
  CIRCLE_GATEWAY_WALLET_MAINNET,
  CIRCLE_GATEWAY_WALLET_TESTNET,
  DEFAULT_CIRCLE_APP_ID,
  DEFAULT_CIRCLE_AUTH_METHODS,
  isAllowedCircleExecuteContract,
  isValidCircleAppId,
  maskAppId,
  parseCircleAuthMethods,
  parseCircleDeviceToken,
  parseCircleError,
  parseCircleRefreshedSession,
  validateCircleAuthMethodsInput,
  validateCircleChallengeInput,
  validateCircleDeviceTokenInput,
  validateCircleRefreshInput,
} from '../circle'

describe('Circle validation (Arc only, SCA for new wallets)', () => {
  it('rejects a non-Arc blockchain', () => {
    const { value, errors } = validateCircleChallengeInput({
      type: 'createWallet', userId: 'stelix-user-1', blockchain: 'ETH',
    })
    expect(value).toBeNull()
    expect(errors.join(' ')).toMatch(/ARC-TESTNET or ARC/)
  })

  it('accepts ARC-TESTNET and ARC', () => {
    for (const blockchain of ['ARC-TESTNET', 'ARC']) {
      const { value, errors } = validateCircleChallengeInput({
        type: 'createWallet', userId: 'stelix-user-1', blockchain,
      })
      expect(errors).toEqual([])
      expect(value?.blockchain).toBe(blockchain)
    }
  })

  it('rejects an unknown challenge type and a short userId', () => {
    const bad = validateCircleChallengeInput({ type: 'sign', userId: 'stelix-user-1', blockchain: 'ARC-TESTNET' })
    expect(bad.value).toBeNull()
    expect(bad.errors.join(' ')).toMatch(/initialize, createWallet, transfer, executeContract or signTypedData/)
    const short = validateCircleChallengeInput({ type: 'createWallet', userId: 'ab', blockchain: 'ARC-TESTNET' })
    expect(short.value).toBeNull()
    expect(short.errors.join(' ')).toMatch(/userId/)
  })

  it('transfer requires destination, amount and a token', () => {
    const base = { type: 'transfer', userId: 'stelix-user-1', blockchain: 'ARC-TESTNET', walletId: 'wallet-1' }
    expect(validateCircleChallengeInput(base).errors.join(' ')).toMatch(/destinationAddress/)
    expect(validateCircleChallengeInput({ ...base, destinationAddress: '0x1111111111111111111111111111111111111111' }).errors.join(' ')).toMatch(/amount/)
    const noToken = validateCircleChallengeInput({
      ...base, destinationAddress: '0x1111111111111111111111111111111111111111', amount: '1.5',
    })
    expect(noToken.errors.join(' ')).toMatch(/tokenId or tokenAddress/)
    const usdc = validateCircleChallengeInput({
      ...base, destinationAddress: '0x1111111111111111111111111111111111111111', amount: '1.5', token: 'USDC',
    })
    expect(usdc.errors).toEqual([])
    expect(usdc.value?.tokenAddress).toBe('0x3600000000000000000000000000000000000000')
    expect(usdc.value?.amounts).toEqual(['1.5'])
  })

  it('executeContract requires a contract address, function and args alias', () => {
    const base = { type: 'executeContract', userId: 'stelix-user-1', blockchain: 'ARC-TESTNET', walletId: 'wallet-1' }
    expect(validateCircleChallengeInput(base).errors.join(' ')).toMatch(/contractAddress/)
    const withFn = validateCircleChallengeInput({
      ...base,
      contractAddress: '0x7777777777777777777777777777777777777777',
      function: 'lock(uint256,uint256)',
      args: ['1000000', '1790000000'],
    })
    expect(withFn.errors).toEqual([])
    expect(withFn.value?.abiFunctionSignature).toBe('lock(uint256,uint256)')
    expect(withFn.value?.abiParameters).toEqual(['1000000', '1790000000'])
  })

  it('maps each challenge type to the exact Circle endpoint, EOA, with an idempotency key', () => {
    const key = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'
    const init = buildCircleChallengeRequest(
      { type: 'initialize', userId: 'stelix-user-1', blockchain: 'ARC-TESTNET', feeLevel: 'MEDIUM' }, key,
    )
    expect(init.path).toBe('/v1/w3s/user/initialize')
    expect(init.body).toEqual({ idempotencyKey: key, accountType: 'EOA', blockchains: ['ARC-TESTNET'] })
    const wallet = buildCircleChallengeRequest(
      { type: 'createWallet', userId: 'stelix-user-1', blockchain: 'ARC-TESTNET', feeLevel: 'MEDIUM' }, key,
    )
    expect(wallet.path).toBe('/v1/w3s/user/wallets')
    expect(wallet.body).toEqual({ idempotencyKey: key, accountType: 'EOA', blockchains: ['ARC-TESTNET'], metadata: [{ name: 'Stelix' }] })
    const transfer = buildCircleChallengeRequest(
      { type: 'transfer', userId: 'stelix-user-1', blockchain: 'ARC', walletId: 'w1', destinationAddress: '0x1111111111111111111111111111111111111111', amounts: ['2'], tokenAddress: '0x3600000000000000000000000000000000000000', feeLevel: 'MEDIUM' }, key,
    )
    expect(transfer.path).toBe('/v1/w3s/user/transactions/transfer')
    const exec = buildCircleChallengeRequest(
      { type: 'executeContract', userId: 'stelix-user-1', blockchain: 'ARC-TESTNET', walletId: 'w1', contractAddress: '0x7777777777777777777777777777777777777777', abiFunctionSignature: 'lock(uint256,uint256)', abiParameters: ['1000000'], feeLevel: 'HIGH' }, key,
    )
    expect(exec.path).toBe('/v1/w3s/user/transactions/contractExecution')
    expect(exec.body.abiFunctionSignature).toBe('lock(uint256,uint256)')
  })

  it('accountType passes through for initialize + createWallet, defaults to EOA when absent', () => {
    const key = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'
    const init = buildCircleChallengeRequest(
      { type: 'initialize', userId: 'stelix-user-1', blockchain: 'ARC', feeLevel: 'MEDIUM', accountType: 'SCA' }, key,
    )
    expect(init.path).toBe('/v1/w3s/user/initialize')
    expect(init.body).toEqual({ idempotencyKey: key, accountType: 'SCA', blockchains: ['ARC'] })
    const wallet = buildCircleChallengeRequest(
      { type: 'createWallet', userId: 'stelix-user-1', blockchain: 'ARC', feeLevel: 'MEDIUM', accountType: 'SCA' }, key,
    )
    expect(wallet.path).toBe('/v1/w3s/user/wallets')
    expect(wallet.body).toEqual({ idempotencyKey: key, accountType: 'SCA', blockchains: ['ARC'], metadata: [{ name: 'Stelix' }] })
    // Absent accountType (older mobile clients) still builds EOA —
    // the switch to SCA is opt-in per creation request, and legacy
    // wallets keep working. Transfer / executeContract never carry
    // an accountType at all.
    const legacy = buildCircleChallengeRequest(
      { type: 'createWallet', userId: 'stelix-user-1', blockchain: 'ARC', feeLevel: 'MEDIUM' }, key,
    )
    expect((legacy.body as { accountType?: string }).accountType).toBe('EOA')
    const transfer = buildCircleChallengeRequest(
      { type: 'transfer', userId: 'stelix-user-1', blockchain: 'ARC', walletId: 'w1', destinationAddress: '0x1111111111111111111111111111111111111111', amounts: ['2'], tokenAddress: '0x3600000000000000000000000000000000000000', feeLevel: 'MEDIUM' }, key,
    )
    expect('accountType' in transfer.body).toBe(false)
  })

  it('validateCircleChallengeInput accepts EOA/SCA, defaults EOA, rejects anything else', () => {
    const base = { type: 'createWallet', userId: 'stelix-user-1', blockchain: 'ARC' }
    expect(validateCircleChallengeInput({ ...base, accountType: 'SCA' }).value?.accountType).toBe('SCA')
    expect(validateCircleChallengeInput({ ...base, accountType: 'EOA' }).value?.accountType).toBe('EOA')
    expect(validateCircleChallengeInput(base).value?.accountType).toBe('EOA')
    const bad = validateCircleChallengeInput({ ...base, accountType: 'FOO' })
    expect(bad.value).toBeNull()
    expect(bad.errors.join(' ')).toMatch(/accountType must be EOA or SCA/)
    // The accountType rides on initialize too — PIN setup creates the
    // first wallet, so it must carry the same type as creation.
    expect(
      validateCircleChallengeInput({ type: 'initialize', userId: 'stelix-user-1', blockchain: 'ARC', accountType: 'SCA' }).value?.accountType,
    ).toBe('SCA')
  })

  it('signTypedData validates typed data + wallet and maps to the Circle signing endpoint', () => {
    const typedData = JSON.stringify({
      domain: { name: 'GatewayWallet', version: '1' },
      types: {},
      primaryType: 'BurnIntent',
      message: { maxFee: '1' },
    })
    const base = { type: 'signTypedData', userId: 'stelix-user-1', blockchain: 'ARC', walletId: 'wallet-1', typedData }
    const ok = validateCircleChallengeInput(base)
    expect(ok.errors).toEqual([])
    expect(ok.value?.typedData).toBe(typedData)
    expect(validateCircleChallengeInput({ ...base, typedData: 'not-json' }).errors.join(' ')).toMatch(/typedData/)
    expect(validateCircleChallengeInput({ ...base, typedData: JSON.stringify({}) }).errors.join(' ')).toMatch(/typedData/)
    expect(validateCircleChallengeInput({ ...base, walletId: '' }).errors.join(' ')).toMatch(/walletId/)
    expect(validateCircleChallengeInput({ ...base, memo: 'x'.repeat(201) }).errors.join(' ')).toMatch(/memo/)
    const req = buildCircleChallengeRequest(
      { type: 'signTypedData', userId: 'stelix-user-1', blockchain: 'ARC', walletId: 'w1', typedData, memo: 'Send 10 USDC', feeLevel: 'MEDIUM' },
      'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    )
    expect(req.path).toBe('/v1/w3s/user/sign/typedData')
    expect(req.body).toEqual({
      idempotencyKey: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
      walletId: 'w1',
      data: typedData,
      memo: 'Send 10 USDC',
    })
  })

  it('Gas Station sponsorship facts: SCA-only, Console policy, 5% fee, testnet $50/day', () => {
    // Sponsorship is a Console policy, not code — there is no SDK
    // call or per-transaction flag for it. These are the facts the
    // admin Circle page renders; if Circle changes the fee model,
    // this test is the tripwire that says to update the page too.
    expect(CIRCLE_GAS_STATION.requiresAccountType).toBe('SCA')
    expect(CIRCLE_GAS_STATION.blockchains).toContain('ARC')
    expect(CIRCLE_GAS_STATION.feePercent).toBe(5)
    expect(CIRCLE_GAS_STATION.invoiceThresholdUsd).toBe(100)
    expect(CIRCLE_GAS_STATION.paymentWindowDays).toBe(7)
    expect(CIRCLE_GAS_STATION.testnetDailyLimitUsd).toBe(50)
    expect(CIRCLE_GAS_STATION.testnetSponsoredToken).toBe('USDC')
  })

  it('executeContract allowlist: vault, Gateway approve + deposit pass; anything else refuses', () => {
    const vault = '0x875C3d3CA3c8E14D293b795225fDd3d6117f4C86'
    const usdc = '0x3600000000000000000000000000000000000000'
    const other = '0x7777777777777777777777777777777777777777'
    // A call ON a registered vault.
    expect(isAllowedCircleExecuteContract({ contractAddress: vault, abiFunctionSignature: 'lock(uint256,uint256)' }, [vault])).toBe(true)
    // The lock flow's approve: Arc USDC approve to a registered vault.
    expect(isAllowedCircleExecuteContract({ contractAddress: usdc, abiFunctionSignature: 'approve(address,uint256)', abiParameters: [vault, '1000000'] }, [vault])).toBe(true)
    // The Gateway deposit flow: approve to the GatewayWallet + deposit on it.
    for (const gw of [CIRCLE_GATEWAY_WALLET_MAINNET, CIRCLE_GATEWAY_WALLET_TESTNET]) {
      expect(isAllowedCircleExecuteContract({ contractAddress: usdc, abiFunctionSignature: 'approve(address,uint256)', abiParameters: [gw, '1000000'] }, [])).toBe(true)
      expect(isAllowedCircleExecuteContract({ contractAddress: gw, abiFunctionSignature: 'deposit(address,uint256)', abiParameters: [usdc, '1000000'] }, [])).toBe(true)
      expect(isAllowedCircleExecuteContract({ contractAddress: gw, abiFunctionSignature: 'depositFor(address,address,uint256)' }, [])).toBe(true)
    }
    // Refusals: random contract, approve to a random spender, deposit elsewhere, wrong function.
    expect(isAllowedCircleExecuteContract({ contractAddress: other, abiFunctionSignature: 'lock(uint256,uint256)' }, [vault])).toBe(false)
    expect(isAllowedCircleExecuteContract({ contractAddress: usdc, abiFunctionSignature: 'approve(address,uint256)', abiParameters: [other, '1000000'] }, [vault])).toBe(false)
    expect(isAllowedCircleExecuteContract({ contractAddress: other, abiFunctionSignature: 'deposit(address,uint256)' }, [])).toBe(false)
    expect(isAllowedCircleExecuteContract({ contractAddress: CIRCLE_GATEWAY_WALLET_MAINNET, abiFunctionSignature: 'withdraw(address,uint256)' }, [])).toBe(false)
    expect(isAllowedCircleExecuteContract({ contractAddress: '', abiFunctionSignature: 'deposit(address,uint256)' }, [])).toBe(false)
  })

  it('executeContract allowlist: Gateway withdrawal — initiateWithdrawal + withdraw, Arc USDC only (Task 2a)', () => {
    const usdc = '0x3600000000000000000000000000000000000000'
    const other = '0x7777777777777777777777777777777777777777'
    for (const gw of [CIRCLE_GATEWAY_WALLET_MAINNET, CIRCLE_GATEWAY_WALLET_TESTNET]) {
      expect(isAllowedCircleExecuteContract({ contractAddress: gw, abiFunctionSignature: 'initiateWithdrawal(address,uint256)', abiParameters: [usdc, '5000000'] }, [])).toBe(true)
      expect(isAllowedCircleExecuteContract({ contractAddress: gw, abiFunctionSignature: 'withdraw(address)', abiParameters: [usdc] }, [])).toBe(true)
      // Any other token is refused — the withdrawal may only ever move Arc USDC.
      expect(isAllowedCircleExecuteContract({ contractAddress: gw, abiFunctionSignature: 'initiateWithdrawal(address,uint256)', abiParameters: [other, '5000000'] }, [])).toBe(false)
      expect(isAllowedCircleExecuteContract({ contractAddress: gw, abiFunctionSignature: 'withdraw(address)', abiParameters: [other] }, [])).toBe(false)
      // Wrong contract, wrong function shape.
      expect(isAllowedCircleExecuteContract({ contractAddress: other, abiFunctionSignature: 'initiateWithdrawal(address,uint256)', abiParameters: [usdc, '5000000'] }, [])).toBe(false)
      expect(isAllowedCircleExecuteContract({ contractAddress: gw, abiFunctionSignature: 'withdraw(address,uint256)', abiParameters: [usdc, '5000000'] }, [])).toBe(false)
    }
  })

  it('masks the App ID and validates its UUID shape', () => {
    expect(maskAppId(null)).toBeNull()
    expect(maskAppId('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')).toBe('aaaaaaaa…')
    expect(isValidCircleAppId('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')).toBe(true)
    expect(isValidCircleAppId('not-a-uuid')).toBe(false)
    expect(isValidCircleAppId('')).toBe(false)
  })

  it('default App ID is the one the user supplied on 2026-11-27 (public identifier)', () => {
    expect(DEFAULT_CIRCLE_APP_ID).toBe('d15deb9f-8d3c-5c06-be01-de05897d30ea')
    expect(isValidCircleAppId(DEFAULT_CIRCLE_APP_ID)).toBe(true)
    expect(maskAppId(DEFAULT_CIRCLE_APP_ID)).toBe('d15deb9f…')
  })

  it('surfaces Circle error code/message honestly, with an HTTP fallback', () => {
    expect(parseCircleError({ code: 155106, message: 'User already exists.' }, 400)).toEqual({ code: 155106, message: 'User already exists.' })
    expect(parseCircleError(null, 502)).toEqual({ code: 502, message: 'Circle API returned HTTP 502.' })
    expect(parseCircleError({ message: '' }, 401)).toEqual({ code: 401, message: 'Circle API returned HTTP 401.' })
  })
})

describe('Circle sign-in methods — config-driven flags (Item 3)', () => {
  it('defaults to PIN-only', () => {
    expect(DEFAULT_CIRCLE_AUTH_METHODS).toEqual({ pin: true, google: false, apple: false, facebook: false, emailOtp: false })
  })

  it('parseCircleAuthMethods reads stored flags, absent rows read as PIN-only defaults', () => {
    expect(parseCircleAuthMethods({})).toEqual({ pin: true, google: false, apple: false, facebook: false, emailOtp: false })
    expect(parseCircleAuthMethods({ pin: '0', google: '1', emailOtp: '1' })).toEqual({ pin: false, google: true, apple: false, facebook: false, emailOtp: true })
    expect(parseCircleAuthMethods({ pin: '1', google: '1', apple: '1', facebook: '1', emailOtp: '1' })).toEqual({ pin: true, google: true, apple: true, facebook: true, emailOtp: true })
  })

  it('validateCircleAuthMethodsInput accepts partial boolean updates, rejects non-booleans', () => {
    expect(validateCircleAuthMethodsInput({ google: true })).toEqual({ settings: { google: true }, errors: [] })
    expect(validateCircleAuthMethodsInput({ google: 1, emailOtp: 0 })).toEqual({ settings: { google: true, emailOtp: false }, errors: [] })
    expect(validateCircleAuthMethodsInput({})).toEqual({ settings: {}, errors: [] })
    const bad = validateCircleAuthMethodsInput({ google: 'yes' })
    expect(bad.settings).toBeNull()
    expect(bad.errors[0]).toMatch(/google must be true or false/)
    expect(validateCircleAuthMethodsInput(null).settings).toBeNull()
  })
})

describe('Circle device-token + refresh validation (Item 3)', () => {
  it('validateCircleDeviceTokenInput requires idempotencyKey + deviceId; email only for the email route', () => {
    expect(
      validateCircleDeviceTokenInput({ idempotencyKey: '11111111-2222-3333-4444-555555555555', deviceId: 'dev-1' }, { email: false }),
    ).toEqual({ value: { idempotencyKey: '11111111-2222-3333-4444-555555555555', deviceId: 'dev-1' }, errors: [] })
    expect(
      validateCircleDeviceTokenInput({ idempotencyKey: '11111111-2222-3333-4444-555555555555', deviceId: 'dev-1', email: 'Test@Example.com' }, { email: true }),
    ).toEqual({ value: { idempotencyKey: '11111111-2222-3333-4444-555555555555', deviceId: 'dev-1', email: 'test@example.com' }, errors: [] })
    expect(validateCircleDeviceTokenInput({ deviceId: 'dev-1' }, { email: false }).value).toBeNull()
    const noEmail = validateCircleDeviceTokenInput({ idempotencyKey: '11111111-2222-3333-4444-555555555555', deviceId: 'dev-1' }, { email: true })
    expect(noEmail.value).toBeNull()
    expect(noEmail.errors[0]).toMatch(/valid email address/)
    const badEmail = validateCircleDeviceTokenInput({ idempotencyKey: '11111111-2222-3333-4444-555555555555', deviceId: 'dev-1', email: 'nope' }, { email: true })
    expect(badEmail.value).toBeNull()
  })

  it('parseCircleDeviceToken accepts Circle’s { data } envelope only', () => {
    expect(parseCircleDeviceToken({ data: { deviceToken: 'dt', deviceEncryptionKey: 'dek' } })).toEqual({ deviceToken: 'dt', deviceEncryptionKey: 'dek' })
    expect(parseCircleDeviceToken({ data: { deviceToken: 'dt' } })).toBeNull()
    expect(parseCircleDeviceToken({ deviceToken: 'dt', deviceEncryptionKey: 'dek' })).toBeNull()
    expect(parseCircleDeviceToken(null)).toBeNull()
  })

  it('validateCircleRefreshInput requires both tokens; deviceId is optional', () => {
    expect(validateCircleRefreshInput({ userToken: 'ut', refreshToken: 'rt' })).toEqual({ value: { userToken: 'ut', refreshToken: 'rt' }, errors: [] })
    expect(validateCircleRefreshInput({ userToken: 'ut', refreshToken: 'rt', deviceId: 'dev-1' }).value).toEqual({ userToken: 'ut', refreshToken: 'rt', deviceId: 'dev-1' })
    expect(validateCircleRefreshInput({ userToken: 'ut' }).value).toBeNull()
    expect(validateCircleRefreshInput({ refreshToken: 'rt' }).value).toBeNull()
  })

  it('parseCircleRefreshedSession keeps a rotated refreshToken, tolerates its absence', () => {
    expect(parseCircleRefreshedSession({ data: { userToken: 't', encryptionKey: 'k', refreshToken: 'r2' } })).toEqual({ userToken: 't', encryptionKey: 'k', refreshToken: 'r2' })
    expect(parseCircleRefreshedSession({ data: { userToken: 't', encryptionKey: 'k' } })).toEqual({ userToken: 't', encryptionKey: 'k' })
    expect(parseCircleRefreshedSession({ data: { userToken: 't' } })).toBeNull()
  })
})

describe('Circle challenge validation — login-token path (Item 3)', () => {
  const base = { type: 'createWallet', blockchain: 'ARC-TESTNET' }

  it('a challenge with a login userToken needs no mapped userId', () => {
    const { value, errors } = validateCircleChallengeInput({ ...base, userToken: 'login-user-token' })
    expect(errors).toEqual([])
    expect(value?.userToken).toBe('login-user-token')
    expect(value?.userId).toBe('')
  })

  it('a login-token challenge still accepts the derived login key as userId', () => {
    const { value } = validateCircleChallengeInput({ ...base, userId: 'social:Google:uuid-1', userToken: 'login-user-token' })
    expect(value?.userId).toBe('social:Google:uuid-1')
    // …and an email key longer than the 50-char PIN-path limit.
    const longEmailKey = `email:${'a'.repeat(45)}@example.com`
    expect(longEmailKey.length).toBeGreaterThan(50)
    expect(validateCircleChallengeInput({ ...base, userId: longEmailKey, userToken: 'login-user-token' }).value).not.toBeNull()
  })

  it('the PIN path still requires a registered-length userId', () => {
    expect(validateCircleChallengeInput({ ...base }).value).toBeNull()
    expect(validateCircleChallengeInput({ ...base, userId: 'abc' }).errors[0]).toMatch(/5–50 characters/)
    expect(validateCircleChallengeInput({ ...base, userId: 'stelix-user-1' }).value?.userId).toBe('stelix-user-1')
  })
})
