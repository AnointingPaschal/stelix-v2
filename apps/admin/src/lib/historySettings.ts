// Stelix Admin — History + Discover source settings. Shared by the
// Worker (server-side validation + /api/sync) and the Chain Manager page
// (client-side validation), so the form and the API enforce the same
// rules. Stored in the existing admin_settings key/value store
// (migration 0016) — no new migration.
//
// Sync field names are contractual: the wallet reads them by name from
// GET /api/sync, so never rename them:
//   smcDaoWallet        string | null — source wallet for the wallet's
//                       "Top SMC DAO tokens" Discover tab. Null = unset:
//                       the wallet shows a plain empty state.
//   historyRpcEndpoint  string | null — RPC endpoint the wallet uses to
//                       fetch on-chain transactions for History. Null =
//                       the wallet's default public RPC.
//   historyCacheEnabled boolean       — cache history on the phone.
//   historyMode         'local' | 'onchain' | 'both' — which History
//                       rows the wallet shows. Default 'both'.
//
// No push tokens or secrets are ever stored or served here. The SMC DAO
// wallet is labelled only as the SMC DAO wallet — never with a person's
// name — in the admin UI and in every message.
import { isAddress } from './deployParams'

export type HistoryMode = 'local' | 'onchain' | 'both'

export const HISTORY_MODES: HistoryMode[] = ['local', 'onchain', 'both']

export const HISTORY_MODE_LABELS: Record<HistoryMode, string> = {
  local: 'Saved on this phone only',
  onchain: 'On-chain only',
  both: 'Both — saved and on-chain',
}

export interface HistorySettings {
  smcDaoWallet: string | null
  historyRpcEndpoint: string | null
  historyCacheEnabled: boolean
  historyMode: HistoryMode
}

/** Defaults served when nothing has been saved yet: no SMC wallet, no
 *  custom RPC, history cached on the phone, both sources shown. */
export const DEFAULT_HISTORY_SETTINGS: HistorySettings = {
  smcDaoWallet: null,
  historyRpcEndpoint: null,
  historyCacheEnabled: true,
  historyMode: 'both',
}

/** admin_settings keys for the four fields. */
export const HISTORY_SETTING_KEYS = {
  smcDaoWallet: 'smc_dao_wallet',
  historyRpcEndpoint: 'history_rpc_endpoint',
  historyCacheEnabled: 'history_cache_enabled',
  historyMode: 'history_mode',
} as const

export function isHistoryMode(v: unknown): v is HistoryMode {
  return v === 'local' || v === 'onchain' || v === 'both'
}

/**
 * Normalise the raw admin_settings values (strings, or absent) into the
 * typed settings the wallet reads. A stored value that no longer
 * validates (e.g. written before validation existed) falls back to its
 * default instead of being served to the wallet.
 */
export function parseHistorySettings(raw: {
  smcDaoWallet?: string | null
  historyRpcEndpoint?: string | null
  historyCacheEnabled?: string | null
  historyMode?: string | null
}): HistorySettings {
  const smc = (raw.smcDaoWallet ?? '').trim()
  const rpc = (raw.historyRpcEndpoint ?? '').trim()
  let rpcEndpoint: string | null = null
  if (rpc !== '') {
    try {
      const url = new URL(rpc)
      if (url.protocol === 'https:' && rpc.length <= 500) rpcEndpoint = rpc
    } catch {
      rpcEndpoint = null
    }
  }
  return {
    smcDaoWallet: smc !== '' && isAddress(smc) ? smc : null,
    historyRpcEndpoint: rpcEndpoint,
    historyCacheEnabled: raw.historyCacheEnabled === undefined || raw.historyCacheEnabled === null
      ? DEFAULT_HISTORY_SETTINGS.historyCacheEnabled
      : raw.historyCacheEnabled === '1',
    historyMode: isHistoryMode(raw.historyMode) ? raw.historyMode : DEFAULT_HISTORY_SETTINGS.historyMode,
  }
}

/**
 * Validate a partial settings update (only the keys present are
 * checked; absent keys are left untouched by the caller). Returns the
 * normalised values to store, or null + errors. Blank / null for the
 * two address-ish fields means "clear it" — the caller deletes the row.
 */
export function validateHistorySettingsInput(input: unknown): {
  settings: Partial<HistorySettings> | null
  errors: string[]
} {
  const errors: string[] = []
  if (typeof input !== 'object' || input === null) {
    return { settings: null, errors: ['settings must be an object'] }
  }
  const p = input as Record<string, unknown>
  const out: Partial<HistorySettings> = {}

  if ('smcDaoWallet' in p) {
    const raw = p.smcDaoWallet
    if (raw === null || raw === undefined || raw === '') {
      out.smcDaoWallet = null
    } else if (typeof raw === 'string' && isAddress(raw.trim())) {
      out.smcDaoWallet = raw.trim()
    } else {
      errors.push('SMC DAO wallet must be a valid 0x address (0x + 40 hex characters), or blank to clear it.')
    }
  }

  if ('historyRpcEndpoint' in p) {
    const raw = p.historyRpcEndpoint
    if (raw === null || raw === undefined || raw === '') {
      out.historyRpcEndpoint = null
    } else if (typeof raw === 'string') {
      const trimmed = raw.trim()
      let ok = false
      try {
        ok = new URL(trimmed).protocol === 'https:' && trimmed.length <= 500
      } catch {
        ok = false
      }
      if (ok) out.historyRpcEndpoint = trimmed
      else errors.push('History RPC endpoint must be a valid https URL, or blank to use the default.')
    } else {
      errors.push('History RPC endpoint must be a valid https URL, or blank to use the default.')
    }
  }

  if ('historyCacheEnabled' in p) {
    const raw = p.historyCacheEnabled
    if (typeof raw === 'boolean') out.historyCacheEnabled = raw
    else if (raw === 1 || raw === 0) out.historyCacheEnabled = raw === 1
    else errors.push('historyCacheEnabled must be true or false.')
  }

  if ('historyMode' in p) {
    if (isHistoryMode(p.historyMode)) out.historyMode = p.historyMode
    else errors.push("historyMode must be 'local', 'onchain' or 'both'.")
  }

  if (errors.length > 0) return { settings: null, errors }
  return { settings: out, errors }
}
