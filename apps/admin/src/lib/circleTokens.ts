// Stelix Admin — Circle ARC token gate. Shared by the Worker
// (server-side validation + /api/sync) and the Circle page
// (client-side validation), so the form and the API enforce the same
// rules. Stored in the existing admin_settings key/value store
// (migration 0016) — no new migration.
//
// ARC has NOT launched (2026-11-29): Circle minted 10B ARC at genesis
// but has not launched it publicly, and NO contract address is
// published anywhere authoritative. The wallet therefore lists ARC
// only when BOTH of these are set here: the switch is ON, and the
// official ARC contract address (pasted from the Circle / Arc docs at
// launch) is saved. While off, ARC does not appear in the wallet at
// all. The two fields are served to the wallet in /api/sync as
// circleArcEnabled / circleArcAddress — the field names are
// contractual, never rename them.
//
// No push tokens or secrets are ever stored or served here.
import { isAddress } from './deployParams'

export interface CircleArcSettings {
  enabled: boolean
  address: string | null
}

/** Defaults served when nothing has been saved yet: ARC off, no
 *  address — the wallet lists no ARC. */
export const DEFAULT_CIRCLE_ARC_SETTINGS: CircleArcSettings = {
  enabled: false,
  address: null,
}

/** admin_settings keys for the two fields. */
export const CIRCLE_ARC_SETTING_KEYS = {
  enabled: 'circle_arc_enabled',
  address: 'circle_arc_address',
} as const

/**
 * Normalise the raw admin_settings values (strings, or absent) into
 * the typed settings the wallet reads. A stored address that no longer
 * validates (e.g. written before validation existed) falls back to
 * null instead of being served to the wallet — ARC stays unlisted
 * rather than appearing on a malformed address.
 */
export function parseCircleArcSettings(raw: {
  enabled?: string | null
  address?: string | null
}): CircleArcSettings {
  const address = (raw.address ?? '').trim()
  return {
    enabled: raw.enabled === '1',
    address: address !== '' && isAddress(address) ? address : null,
  }
}

/**
 * Validate a partial settings update (only the keys present are
 * checked; absent keys are left untouched by the caller). Returns the
 * normalised values to store, or null + errors. Blank / null for the
 * address means "clear it" — the caller deletes the row.
 *
 * Switching ARC on in the SAME update that clears the address is
 * rejected: the wallet lists ARC only with a valid address, so an
 * on-with-no-address save would be a dead switch. Staging an address
 * while the switch stays off is allowed, and switching on without
 * touching the address is allowed (the stored address, if any, is
 * what the wallet reads).
 */
export function validateCircleArcSettingsInput(input: unknown): {
  settings: Partial<CircleArcSettings> | null
  errors: string[]
} {
  const errors: string[] = []
  if (typeof input !== 'object' || input === null) {
    return { settings: null, errors: ['settings must be an object'] }
  }
  const p = input as Record<string, unknown>
  const out: Partial<CircleArcSettings> = {}

  if ('enabled' in p) {
    const raw = p.enabled
    if (typeof raw === 'boolean') out.enabled = raw
    else if (raw === 1 || raw === 0) out.enabled = raw === 1
    else errors.push('enabled must be true or false.')
  }

  if ('address' in p) {
    const raw = p.address
    if (raw === null || raw === undefined || raw === '') {
      out.address = null
    } else if (typeof raw === 'string' && isAddress(raw.trim())) {
      out.address = raw.trim()
    } else {
      errors.push('ARC contract address must be a valid 0x address (0x + 40 hex characters), or blank to clear it.')
    }
  }

  if (out.enabled === true && 'address' in out && out.address === null) {
    errors.push('Set the official ARC contract address before switching ARC on — the wallet lists ARC only with a valid address.')
  }

  if (errors.length > 0) return { settings: null, errors }
  return { settings: out, errors }
}

// ---------------------------------------------------------------------------
// USYC yield gate (Item 5, 2026-11-29) — one switch, default OFF.
// ---------------------------------------------------------------------------
//
// Mirrors the ARC gate's storage pattern (admin_settings key/value,
// migration 0016 — no new migration) and its /api/sync serving: the
// Worker serves the flag as circleUsycYieldEnabled and the wallet
// shows the USYC yield section only when it is on.
//
// WHY THERE IS NO SECOND FIELD AND NO ON-CHAIN CHECK: USYC is a
// permissioned token for eligible institutions only (non-U.S. persons
// under Regulation S, qualified-purchaser certification, Circle Mint
// or Hashnote onboarding, $100,000 minimum, wallet allowlisting via
// the Entitlements contract 0xb69ecb156Dc0028198028c501340d5367845ca72).
// No Entitlements read method (no isAllowlisted / isEntitled /
// hasRole) is published in the Arc docs, Circle's USYC docs or
// Hashnote's USYC docs — they list the contract address only — and
// the Arc explorer's contract-ABI API returned HTTP 403 when queried
// 2026-11-29, so no allowlist check can be verified from inside the
// app. Likewise the Oracle (0x4BC8d5aCD3d040d2903dD9C5B7048520c6ff537A)
// publishes its address only; its read method / decimals were not
// verified, so no yield figure is ever shown. The section the switch
// reveals therefore contains only the honest unavailable state — no
// yield, no subscribe / redeem flow. The Teller write path IS
// verified (Circle quickstart: deposit(uint256,address) /
// redeem(uint256,address,address) on
// 0x51A8CE47dC08ba5CD19c7aa84EA6fD6664f60f9b), but building it for a
// non-allowlisted individual wallet would be a dead button: the
// calls revert on-chain. Do NOT add a subscribe flow here until an
// eligible institution's allowlisted wallet is in use.

export interface CircleUsycYieldSettings {
  enabled: boolean
}

/** Defaults served when nothing has been saved yet: the yield
 *  section is off — the wallet shows nothing new. */
export const DEFAULT_CIRCLE_USYC_YIELD_SETTINGS: CircleUsycYieldSettings = {
  enabled: false,
}

/** admin_settings key for the flag. */
export const CIRCLE_USYC_YIELD_SETTING_KEYS = {
  enabled: 'circle_usyc_yield_enabled',
} as const

/** Normalise the raw admin_settings value (string, or absent) into
 *  the typed setting the wallet reads. Anything other than '1' is
 *  off — a missing row means the admin never touched the switch. */
export function parseCircleUsycYieldSettings(raw: {
  enabled?: string | null
}): CircleUsycYieldSettings {
  return {
    enabled: raw.enabled === '1',
  }
}

/**
 * Validate a partial settings update (only the keys present are
 * checked; absent keys are left untouched by the caller). Returns the
 * normalised value to store, or null + errors.
 */
export function validateCircleUsycYieldSettingsInput(input: unknown): {
  settings: Partial<CircleUsycYieldSettings> | null
  errors: string[]
} {
  const errors: string[] = []
  if (typeof input !== 'object' || input === null) {
    return { settings: null, errors: ['settings must be an object'] }
  }
  const p = input as Record<string, unknown>
  const out: Partial<CircleUsycYieldSettings> = {}

  if ('enabled' in p) {
    const raw = p.enabled
    if (typeof raw === 'boolean') out.enabled = raw
    else if (raw === 1 || raw === 0) out.enabled = raw === 1
    else errors.push('enabled must be true or false.')
  }

  if (errors.length > 0) return { settings: null, errors }
  return { settings: out, errors }
}
