// Stelix Admin — Circle product switches (Admin → Circle Products,
// /circle-products). One on/off switch per Circle product, served to
// the wallet in GET /api/sync as the nested `circleProducts` object.
//
// Storage: the four NEW switches live in admin_settings (migration
// 0016, no new migration). The other three REUSE existing flags —
// they are not duplicated here:
// - usycYield reuses the USYC yield gate (circle_usyc_yield_enabled,
//   src/lib/circleTokens.ts) — the products page shows the same
//   switch; it only reveals the yield section, which reports USYC as
//   unavailable (no yield, no subscribe / redeem flow).
// - arc reuses the ARC token gate (circle_arc_enabled,
//   src/lib/circleTokens.ts) — the products page shows the switch
//   only; the contract address stays on the Circle page.
// - socialLogin is DERIVED from the per-method flags
//   (circle_auth_google / apple / facebook, src/lib/circle.ts):
//   on when any social method is on. The products page switch turns
//   Google, Apple and Facebook on or off TOGETHER; fine-tuning stays
//   on the Circle page. The wallet's sign-in chooser is still driven
//   by the per-method flags (authMethods), never by this switch.
//
// Defaults (nothing saved yet): the four new products are ON —
// switching a product off is an explicit admin act. The wallet
// hides / disables a switched-off product within one sync poll
// (~45s).
export interface CircleProducts {
  gateway: boolean
  bridge: boolean
  eurc: boolean
  cirbtc: boolean
  usycYield: boolean
  arc: boolean
  socialLogin: boolean
}

/** Defaults served when nothing has been saved yet. */
export const DEFAULT_CIRCLE_PRODUCTS: CircleProducts = {
  gateway: true,
  bridge: true,
  eurc: true,
  cirbtc: true,
  usycYield: false,
  arc: false,
  socialLogin: false,
}

/** admin_settings keys for the four switches this page owns. */
export const CIRCLE_PRODUCT_SETTING_KEYS = {
  gateway: 'circle_products_gateway',
  bridge: 'circle_products_bridge',
  eurc: 'circle_products_eurc',
  cirbtc: 'circle_products_cirbtc',
} as const

export type CircleProductKey = 'gateway' | 'bridge' | 'eurc' | 'cirbtc'

/** The four switches this page owns, in display order. */
export const CIRCLE_PRODUCT_KEYS: CircleProductKey[] = ['gateway', 'bridge', 'eurc', 'cirbtc']

/**
 * Normalise the raw admin_settings values (strings, or absent) into
 * the typed flags the wallet reads, merging in the three reused
 * flags the caller passes in (already parsed by their own getters).
 * Absent rows read as the defaults (new products ON).
 */
export function parseCircleProducts(raw: {
  gateway?: string | null
  bridge?: string | null
  eurc?: string | null
  cirbtc?: string | null
  usycYield?: boolean
  arc?: boolean
  socialLogin?: boolean
}): CircleProducts {
  const on = (v: string | null | undefined): boolean => v === undefined || v === null ? true : v === '1'
  return {
    gateway: on(raw.gateway),
    bridge: on(raw.bridge),
    eurc: on(raw.eurc),
    cirbtc: on(raw.cirbtc),
    usycYield: raw.usycYield === true,
    arc: raw.arc === true,
    socialLogin: raw.socialLogin === true,
  }
}

/**
 * Validate a partial products update (only the keys present are
 * checked; absent keys are left untouched by the caller). Each flag
 * must be a boolean (or 0/1). The reused flags (usycYield / arc /
 * socialLogin) are validated here too, but the Worker writes them
 * through their own settings — this page never writes a second copy
 * of those keys.
 */
export function validateCircleProductsInput(input: unknown): {
  settings: Partial<CircleProducts> | null
  errors: string[]
} {
  const errors: string[] = []
  if (typeof input !== 'object' || input === null) {
    return { settings: null, errors: ['settings must be an object'] }
  }
  const p = input as Record<string, unknown>
  const out: Partial<CircleProducts> = {}
  const keys: (keyof CircleProducts)[] = ['gateway', 'bridge', 'eurc', 'cirbtc', 'usycYield', 'arc', 'socialLogin']
  for (const key of keys) {
    if (key in p) {
      const raw = p[key]
      if (typeof raw === 'boolean') out[key] = raw
      else if (raw === 1 || raw === 0) out[key] = raw === 1
      else errors.push(`${key} must be true or false.`)
    }
  }
  if (errors.length > 0) return { settings: null, errors }
  return { settings: out, errors }
}
