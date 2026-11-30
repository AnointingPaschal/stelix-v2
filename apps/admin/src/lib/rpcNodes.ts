// Stelix Admin — admin-managed RPC nodes. Shared by the Worker
// (server-side validation + /api/sync) and the RPC Nodes page
// (client-side validation), so the form and the API enforce the same
// rules. Stored in the rpc_nodes table (migration 0025) — one row per
// node URL per chain.
//
// The wallet reads the ENABLED nodes from GET /api/sync as `rpcNodes`
// and tries them in order when it fetches on-chain history: if the
// first node fails (or refuses the lookup, as the public BNB nodes do
// with eth_getLogs), the next one is tried. When no admin node is
// configured for a chain, the wallet falls back to the legacy single
// History RPC endpoint (Chain Manager) and then to its built-in public
// RPCs — an empty table changes nothing.
//
// Sync field names are contractual: the wallet reads them by name from
// GET /api/sync, so never rename them:
//   rpcNodes  { chainId, url, label, enabled }[] — enabled nodes only,
//             in try order (sort_order), grouped by the wallet per chain.
//
// Node URLs are never secrets: a public RPC URL carries no key. If a
// node URL ever contains an API key (e.g. ?apiKey=…), it is still
// served to the wallet — that is the point of the node — but the admin
// UI warns when the URL looks keyed, so it is a deliberate choice.
export interface RpcNodeRow {
  id: number
  chainId: string
  url: string
  label: string | null
  enabled: boolean
  sortOrder: number
  createdAt: string | null
}

export interface RpcNodeInput {
  chainId: string
  url: string
  label?: string | null
}

export interface RpcNodePatch {
  url?: string
  label?: string | null
  enabled?: boolean
  sortOrder?: number
  move?: 'up' | 'down'
}

/** A node URL must be https (public RPCs are https). Plain http is
 *  accepted only for a local node, so a self-hosted node on the same
 *  network can still be added. At most 500 characters. */
export function isRpcNodeUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 500) return false
  try {
    const url = new URL(trimmed)
    if (url.protocol === 'https:') return true
    if (url.protocol !== 'http:') return false
    const host = url.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host.startsWith('192.168.') || host.startsWith('10.')
  } catch {
    return false
  }
}

/** True when the URL looks like it carries an API key — the admin UI
 *  warns, but saving stays allowed (the node is meant to be used). */
export function rpcNodeUrlLooksKeyed(url: string): boolean {
  return /apikey|api_key|api-key|access_token|token=/i.test(url)
}

/** Chain ids are the registry slugs (e.g. 'bnb', 'arc-mainnet'):
 *  lowercase letters, digits and dashes, 1–64 characters. */
export function isRpcNodeChainId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(raw.trim())
}

/**
 * Validate a new node (POST). Returns the normalised values to store,
 * or null + errors. Label is optional, at most 100 characters.
 */
export function validateRpcNodeInput(input: unknown): {
  node: RpcNodeInput | null
  errors: string[]
} {
  const errors: string[] = []
  if (typeof input !== 'object' || input === null) {
    return { node: null, errors: ['node must be an object'] }
  }
  const p = input as Record<string, unknown>
  let chainId = ''
  let url = ''
  let label: string | null = null
  if (!isRpcNodeChainId(p.chainId)) {
    errors.push('chain must be a chain id (e.g. bnb, arc-mainnet).')
  } else {
    chainId = String(p.chainId).trim()
  }
  if (!isRpcNodeUrl(p.url)) {
    errors.push('node URL must be a valid https URL (http is allowed only for a local node).')
  } else {
    url = String(p.url).trim()
  }
  if (p.label !== undefined && p.label !== null && p.label !== '') {
    if (typeof p.label !== 'string' || p.label.trim().length > 100) {
      errors.push('label must be 100 characters or fewer.')
    } else {
      label = p.label.trim()
    }
  }
  if (errors.length > 0) return { node: null, errors }
  return { node: { chainId, url, label }, errors }
}

/**
 * Validate a partial node update (PATCH). Only the keys present are
 * checked; absent keys are left untouched by the caller. `move`
 * ('up' / 'down') swaps the node's order with its neighbour in the
 * same chain; it cannot be combined with sortOrder.
 */
export function validateRpcNodePatch(input: unknown): {
  patch: RpcNodePatch | null
  errors: string[]
} {
  const errors: string[] = []
  if (typeof input !== 'object' || input === null) {
    return { patch: null, errors: ['update must be an object'] }
  }
  const p = input as Record<string, unknown>
  const out: RpcNodePatch = {}
  if ('url' in p) {
    if (!isRpcNodeUrl(p.url)) errors.push('node URL must be a valid https URL (http is allowed only for a local node).')
    else out.url = String(p.url).trim()
  }
  if ('label' in p) {
    if (p.label === null || p.label === '') out.label = null
    else if (typeof p.label === 'string' && p.label.trim().length <= 100) out.label = p.label.trim()
    else errors.push('label must be 100 characters or fewer.')
  }
  if ('enabled' in p) {
    if (typeof p.enabled === 'boolean') out.enabled = p.enabled
    else if (p.enabled === 1 || p.enabled === 0) out.enabled = p.enabled === 1
    else errors.push('enabled must be true or false.')
  }
  if ('sortOrder' in p) {
    if (typeof p.sortOrder === 'number' && Number.isFinite(p.sortOrder)) out.sortOrder = Math.trunc(p.sortOrder)
    else errors.push('sortOrder must be a number.')
  }
  if ('move' in p) {
    if (p.move === 'up' || p.move === 'down') out.move = p.move
    else errors.push("move must be 'up' or 'down'.")
  }
  if (out.move !== undefined && out.sortOrder !== undefined) {
    errors.push('move and sortOrder cannot be combined — use one or the other.')
  }
  if (errors.length > 0) return { patch: null, errors }
  if (Object.keys(out).length === 0) return { patch: null, errors: ['nothing to update'] }
  return { patch: out, errors }
}

/** Parse one D1 rpc_nodes row (or a /api/sync rpcNodes entry) into a
 *  typed node, or null when the shape is wrong — a bad row never
 *  breaks the list or the wallet sync. */
export function parseRpcNodeRow(row: unknown): RpcNodeRow | null {
  if (typeof row !== 'object' || row === null) return null
  const r = row as Record<string, unknown>
  const id = typeof r.id === 'number' ? r.id : null
  const chainId = typeof r.chain_id === 'string' ? r.chain_id : typeof r.chainId === 'string' ? r.chainId : null
  const url = typeof r.url === 'string' ? r.url : null
  if (id === null || chainId === null || url === null) return null
  if (!isRpcNodeChainId(chainId) || !isRpcNodeUrl(url)) return null
  return {
    id,
    chainId,
    url,
    label: typeof r.label === 'string' && r.label !== '' ? r.label : null,
    enabled: r.enabled === 1 || r.enabled === true,
    sortOrder: typeof r.sort_order === 'number' ? r.sort_order : typeof r.sortOrder === 'number' ? r.sortOrder : 0,
    createdAt: typeof r.created_at === 'string' ? r.created_at : null,
  }
}

/** Parse the /api/sync rpcNodes array the way the wallet does: only
 *  well-formed, enabled nodes, in the order served. */
export function parseRpcNodes(value: unknown): RpcNodeRow[] {
  if (!Array.isArray(value)) return []
  return value
    .map(parseRpcNodeRow)
    .filter((n): n is RpcNodeRow => n !== null && n.enabled)
}
