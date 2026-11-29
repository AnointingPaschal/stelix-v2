import { describe, expect, it } from 'vitest'
import {
  CIRCLE_ARC_SETTING_KEYS,
  DEFAULT_CIRCLE_ARC_SETTINGS,
  parseCircleArcSettings,
  validateCircleArcSettingsInput,
} from './circleTokens'

const ADDR = '0x1111111111111111111111111111111111111111'

describe('circleTokens (ARC gate)', () => {
  it('defaults: ARC off, no address', () => {
    expect(parseCircleArcSettings({})).toEqual(DEFAULT_CIRCLE_ARC_SETTINGS)
    expect(DEFAULT_CIRCLE_ARC_SETTINGS).toEqual({ enabled: false, address: null })
    expect(CIRCLE_ARC_SETTING_KEYS).toEqual({
      enabled: 'circle_arc_enabled',
      address: 'circle_arc_address',
    })
  })

  it('parses stored admin_settings values, falling back on bad ones', () => {
    expect(parseCircleArcSettings({ enabled: '1', address: ADDR })).toEqual({
      enabled: true,
      address: ADDR,
    })
    // A stored address that no longer validates falls back to null.
    expect(parseCircleArcSettings({ enabled: '1', address: 'not-an-address' })).toEqual({
      enabled: true,
      address: null,
    })
    expect(parseCircleArcSettings({ enabled: '0', address: ADDR })).toEqual({
      enabled: false,
      address: ADDR,
    })
    expect(parseCircleArcSettings({ enabled: 'yes', address: ADDR })).toEqual({
      enabled: false,
      address: ADDR,
    })
  })

  it('validates a partial update', () => {
    // Staging an address while the switch stays off is allowed.
    expect(validateCircleArcSettingsInput({ address: ADDR })).toEqual({
      settings: { address: ADDR },
      errors: [],
    })
    // Switching on without touching the address is allowed.
    expect(validateCircleArcSettingsInput({ enabled: true })).toEqual({
      settings: { enabled: true },
      errors: [],
    })
    // Switching on AND clearing the address in one update is rejected.
    const onWithoutAddress = validateCircleArcSettingsInput({ enabled: true, address: null })
    expect(onWithoutAddress.settings).toBeNull()
    expect(onWithoutAddress.errors.length).toBeGreaterThan(0)
    // A malformed address is rejected.
    const bad = validateCircleArcSettingsInput({ address: 'bogus' })
    expect(bad.settings).toBeNull()
    expect(bad.errors.length).toBeGreaterThan(0)
    // A non-object body is rejected.
    expect(validateCircleArcSettingsInput('nope').settings).toBeNull()
    // 1/0 are accepted as booleans.
    expect(validateCircleArcSettingsInput({ enabled: 1 })).toEqual({
      settings: { enabled: true },
      errors: [],
    })
  })
})
