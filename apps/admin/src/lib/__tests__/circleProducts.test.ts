import { describe, expect, it } from 'vitest'
import {
  CIRCLE_PRODUCT_KEYS,
  CIRCLE_PRODUCT_SETTING_KEYS,
  DEFAULT_CIRCLE_PRODUCTS,
  parseCircleProducts,
  validateCircleProductsInput,
} from '../circleProducts'

describe('parseCircleProducts (admin side — raw admin_settings rows)', () => {
  it('defaults to the new four ON, USYC yield + ARC + social login OFF, when nothing is saved', () => {
    expect(parseCircleProducts({})).toEqual(DEFAULT_CIRCLE_PRODUCTS)
    expect(DEFAULT_CIRCLE_PRODUCTS).toEqual({
      gateway: true,
      bridge: true,
      eurc: true,
      cirbtc: true,
      usycYield: false,
      arc: false,
      socialLogin: false,
    })
  })

  it('reads the stored 1 / 0 strings for the four owned switches', () => {
    expect(parseCircleProducts({ gateway: '0' }).gateway).toBe(false)
    expect(parseCircleProducts({ gateway: '1' }).gateway).toBe(true)
    expect(parseCircleProducts({ bridge: '0', eurc: '0', cirbtc: '0' })).toMatchObject({
      bridge: false,
      eurc: false,
      cirbtc: false,
      gateway: true,
    })
    expect(parseCircleProducts({ gateway: 'bogus' }).gateway).toBe(false) // any non-'1' stored value reads as off
  })

  it('merges in the three reused flags the caller passes (already parsed by their own getters)', () => {
    expect(parseCircleProducts({ usycYield: true, arc: true, socialLogin: true })).toMatchObject({
      usycYield: true,
      arc: true,
      socialLogin: true,
    })
    expect(parseCircleProducts({ usycYield: false }).usycYield).toBe(false)
  })

  it('owns exactly the four new switches — the other three reuse existing keys', () => {
    expect(CIRCLE_PRODUCT_KEYS).toEqual(['gateway', 'bridge', 'eurc', 'cirbtc'])
    expect(CIRCLE_PRODUCT_SETTING_KEYS).toEqual({
      gateway: 'circle_products_gateway',
      bridge: 'circle_products_bridge',
      eurc: 'circle_products_eurc',
      cirbtc: 'circle_products_cirbtc',
    })
  })
})

describe('validateCircleProductsInput', () => {
  it('accepts a partial update of booleans', () => {
    const { settings, errors } = validateCircleProductsInput({ gateway: false })
    expect(errors).toEqual([])
    expect(settings).toEqual({ gateway: false })
  })

  it('accepts 0 / 1 as booleans', () => {
    expect(validateCircleProductsInput({ bridge: 0 }).settings).toEqual({ bridge: false })
    expect(validateCircleProductsInput({ bridge: 1 }).settings).toEqual({ bridge: true })
  })

  it('accepts the reused flags too (the Worker writes them through their own settings)', () => {
    expect(validateCircleProductsInput({ usycYield: true, socialLogin: false }).settings).toEqual({
      usycYield: true,
      socialLogin: false,
    })
  })

  it('rejects a non-boolean; unknown keys are ignored, not errors', () => {
    const { settings, errors } = validateCircleProductsInput({ gateway: 'off' })
    expect(settings).toBeNull()
    expect(errors).toEqual(['gateway must be true or false.'])
    expect(validateCircleProductsInput({ bogus: true }).settings).toEqual({})
    expect(validateCircleProductsInput('nope').settings).toBeNull()
    expect(validateCircleProductsInput(null).settings).toBeNull()
  })
})
