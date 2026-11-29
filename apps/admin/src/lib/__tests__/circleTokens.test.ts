/**
 * USYC yield gate (Item 5) — admin_settings parse + validation.
 *
 * One switch, default OFF, stored as '1'/'0' under
 * circle_usyc_yield_enabled. The switch only reveals the yield
 * section in the Circle wallet; the section itself reports USYC as
 * unavailable (no yield figures, no subscribe / redeem flow).
 */
import { describe, expect, it } from 'vitest'
import {
  CIRCLE_USYC_YIELD_SETTING_KEYS,
  DEFAULT_CIRCLE_USYC_YIELD_SETTINGS,
  parseCircleUsycYieldSettings,
  validateCircleUsycYieldSettingsInput,
} from '../circleTokens'

describe('USYC yield gate settings (Item 5)', () => {
  it('defaults to OFF and uses the fixed admin_settings key', () => {
    expect(DEFAULT_CIRCLE_USYC_YIELD_SETTINGS).toEqual({ enabled: false })
    expect(CIRCLE_USYC_YIELD_SETTING_KEYS).toEqual({ enabled: 'circle_usyc_yield_enabled' })
  })

  it('parses the stored value: only "1" is on', () => {
    expect(parseCircleUsycYieldSettings({ enabled: '1' })).toEqual({ enabled: true })
    expect(parseCircleUsycYieldSettings({ enabled: '0' })).toEqual({ enabled: false })
    expect(parseCircleUsycYieldSettings({ enabled: null })).toEqual({ enabled: false })
    expect(parseCircleUsycYieldSettings({})).toEqual({ enabled: false })
  })

  it('validates a partial update: boolean or 0/1 only, absent keys untouched', () => {
    expect(validateCircleUsycYieldSettingsInput({ enabled: true })).toEqual({
      settings: { enabled: true },
      errors: [],
    })
    expect(validateCircleUsycYieldSettingsInput({ enabled: 0 })).toEqual({
      settings: { enabled: false },
      errors: [],
    })
    expect(validateCircleUsycYieldSettingsInput({})).toEqual({ settings: {}, errors: [] })
  })

  it('rejects a non-object body and a mistyped flag', () => {
    const notObject = validateCircleUsycYieldSettingsInput('on')
    expect(notObject.settings).toBeNull()
    expect(notObject.errors.join(' ')).toMatch(/must be an object/)

    const mistyped = validateCircleUsycYieldSettingsInput({ enabled: 'yes' })
    expect(mistyped.settings).toBeNull()
    expect(mistyped.errors.join(' ')).toMatch(/enabled must be true or false/)
  })
})
