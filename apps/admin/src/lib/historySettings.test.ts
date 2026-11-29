import { describe, expect, it } from 'vitest'
import {
  DEFAULT_HISTORY_SETTINGS,
  HISTORY_SETTING_KEYS,
  parseHistorySettings,
  validateHistorySettingsInput,
} from './historySettings'

const ADDR = '0x1111111111111111111111111111111111111111'

describe('historySettings', () => {
  it('defaults: no wallet, no RPC, cache on, mode both', () => {
    expect(parseHistorySettings({})).toEqual(DEFAULT_HISTORY_SETTINGS)
    expect(DEFAULT_HISTORY_SETTINGS).toEqual({
      smcDaoWallet: null,
      historyRpcEndpoint: null,
      historyCacheEnabled: true,
      historyMode: 'both',
    })
  })

  it('parses stored admin_settings values, falling back on bad ones', () => {
    expect(parseHistorySettings({
      smcDaoWallet: ADDR,
      historyRpcEndpoint: 'https://rpc.example.com',
      historyCacheEnabled: '0',
      historyMode: 'onchain',
    })).toEqual({
      smcDaoWallet: ADDR,
      historyRpcEndpoint: 'https://rpc.example.com',
      historyCacheEnabled: false,
      historyMode: 'onchain',
    })
    // A stored value that no longer validates falls back to its default.
    expect(parseHistorySettings({
      smcDaoWallet: 'not-an-address',
      historyRpcEndpoint: 'http://insecure.example.com',
      historyCacheEnabled: '1',
      historyMode: 'bogus',
    })).toEqual({
      smcDaoWallet: null,
      historyRpcEndpoint: null,
      historyCacheEnabled: true,
      historyMode: 'both',
    })
  })

  it('admin_settings keys are the agreed ones', () => {
    expect(HISTORY_SETTING_KEYS).toEqual({
      smcDaoWallet: 'smc_dao_wallet',
      historyRpcEndpoint: 'history_rpc_endpoint',
      historyCacheEnabled: 'history_cache_enabled',
      historyMode: 'history_mode',
    })
  })

  it('validates a full update and blank/null clears the address fields', () => {
    const { settings, errors } = validateHistorySettingsInput({
      smcDaoWallet: ADDR,
      historyRpcEndpoint: 'https://rpc.example.com',
      historyCacheEnabled: false,
      historyMode: 'local',
    })
    expect(errors).toEqual([])
    expect(settings).toEqual({
      smcDaoWallet: ADDR,
      historyRpcEndpoint: 'https://rpc.example.com',
      historyCacheEnabled: false,
      historyMode: 'local',
    })
    const cleared = validateHistorySettingsInput({ smcDaoWallet: '', historyRpcEndpoint: null })
    expect(cleared.errors).toEqual([])
    expect(cleared.settings).toEqual({ smcDaoWallet: null, historyRpcEndpoint: null })
  })

  it('validates a partial update — absent keys are untouched', () => {
    const { settings, errors } = validateHistorySettingsInput({ historyMode: 'onchain' })
    expect(errors).toEqual([])
    expect(settings).toEqual({ historyMode: 'onchain' })
  })

  it('rejects a bad wallet address, a non-https RPC, a bad cache flag and a bad mode', () => {
    expect(validateHistorySettingsInput({ smcDaoWallet: '0x1234' }).errors[0]).toMatch(/SMC DAO wallet/)
    expect(validateHistorySettingsInput({ smcDaoWallet: 'not-an-address' }).errors[0]).toMatch(/SMC DAO wallet/)
    expect(validateHistorySettingsInput({ historyRpcEndpoint: 'http://rpc.example.com' }).errors[0]).toMatch(/https/)
    expect(validateHistorySettingsInput({ historyRpcEndpoint: 'not-a-url' }).errors[0]).toMatch(/https/)
    expect(validateHistorySettingsInput({ historyCacheEnabled: 'yes' }).errors[0]).toMatch(/historyCacheEnabled/)
    expect(validateHistorySettingsInput({ historyMode: 'all' }).errors[0]).toMatch(/historyMode/)
    expect(validateHistorySettingsInput(null).errors).toEqual(['settings must be an object'])
  })
})
