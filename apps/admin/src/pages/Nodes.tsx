import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, CheckCircle2, Pencil, Play, Plus, Server, Trash2, X, XCircle } from 'lucide-react'
import { api } from '../lib/api'
import type { Chain, RpcNode } from '../lib/types'
import { isRpcNodeUrl, rpcNodeUrlLooksKeyed, validateRpcNodeInput } from '../lib/rpcNodes'
import { PageHeader } from '../components/ui'
import { AlertModal } from '../components/AlertModal'

/** One node's live test result (from this browser). Two probes, not
 *  one: a node can answer eth_blockNumber yet refuse eth_getLogs
 *  (publicnode does exactly that — rate-limited on log queries), and
 *  only the second probe says whether the node can actually serve
 *  History. A failed test never blocks saving — some nodes refuse
 *  browser requests (CORS) but still answer the wallet app. */
type TestResult = { ok: boolean; block?: number; ms: number; error?: string; logsOk?: boolean; logsError?: string }

/** Centred edit modal (same .alert-overlay + .modal-card pattern as
 *  the Releases page edit modal): prefilled with the node's current
 *  URL / label; saving updates it in place. */
function EditNodeModal({ node, onClose, onSaved, onError }: {
  node: RpcNode
  onClose: () => void
  onSaved: (message: string) => void
  onError: (message: string) => void
}) {
  const [url, setUrl] = useState(node.url)
  const [label, setLabel] = useState(node.label ?? '')
  const [saving, setSaving] = useState(false)

  const save = async () => {
    const u = url.trim()
    if (!isRpcNodeUrl(u)) { onError('Node URL must be a valid https URL (http is allowed only for a local node).'); return }
    if (label.trim().length > 100) { onError('Label must be 100 characters or fewer.'); return }
    setSaving(true)
    try {
      await api.updateNode(node.id, { url: u, label: label.trim() || null })
      onSaved(`Node updated. The wallet picks it up on its next sync.`)
      onClose()
    } catch (e) { onError(e instanceof Error ? e.message : 'Could not update node.') }
    setSaving(false)
  }

  return (
    <div className="alert-overlay" role="dialog" aria-modal="true" aria-label={`Edit node ${node.url}`} onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <button className="alert-close" onClick={onClose} aria-label="Close"><X /></button>
        <h3>Edit node — {node.chainId}</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          The wallet tries this chain&apos;s nodes in order and falls back to the next one when a node fails.
        </p>
        <label>Node URL</label>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
        <label>Label (optional)</label>
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Ankr, QuickNode, self-hosted" />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 16 }}>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn mint" onClick={save} disabled={saving}>
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </div>
    </div>
  )
}

async function testNode(url: string): Promise<TestResult> {
  const started = Date.now()
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 15_000)
  const rpc = async (method: string, params: unknown[]): Promise<{ result?: unknown; error?: { code?: unknown; message?: string } }> => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: ctrl.signal,
    })
    return (await res.json()) as { result?: unknown; error?: { code?: unknown; message?: string } }
  }
  try {
    const bn = await rpc('eth_blockNumber', [])
    if (bn?.error) return { ok: false, ms: Date.now() - started, error: `node answered with an error (${String(bn.error.code ?? '?')})` }
    const block = typeof bn?.result === 'string' ? parseInt(bn.result, 16) : NaN
    if (!Number.isFinite(block)) return { ok: false, ms: Date.now() - started, error: 'node answered, but without a block number' }
    // Second probe — can this node serve History at all? A 10-block
    // Transfer-log query for an address that never moves (the zero
    // address) returns ~0 logs when the endpoint serves log queries,
    // and an error when it refuses them. This is what the wallet's
    // History scan actually needs.
    try {
      const logs = await rpc('eth_getLogs', [{
        fromBlock: `0x${(block - 9).toString(16)}`,
        toBlock: `0x${block.toString(16)}`,
        topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', '0x0000000000000000000000000000000000000000000000000000000000000000'],
      }])
      if (logs?.error) {
        return { ok: true, block, ms: Date.now() - started, logsOk: false, logsError: String(logs.error.message ?? logs.error.code ?? 'refused') }
      }
      return { ok: true, block, ms: Date.now() - started, logsOk: true }
    } catch {
      return { ok: true, block, ms: Date.now() - started, logsOk: false, logsError: 'the history lookup did not answer' }
    }
  } catch {
    return { ok: false, ms: Date.now() - started, error: 'did not answer from this browser — the wallet app may still reach it (some nodes block browser requests)' }
  } finally {
    clearTimeout(timer)
  }
}

export default function Nodes() {
  const [chains, setChains] = useState<Chain[]>([])
  const [nodes, setNodes] = useState<RpcNode[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [chainId, setChainId] = useState('')
  const [url, setUrl] = useState('')
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [editNode, setEditNode] = useState<RpcNode | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<RpcNode | null>(null)
  const [tests, setTests] = useState<Record<number, TestResult>>({})
  const [testing, setTesting] = useState<Record<number, boolean>>({})

  const load = () => {
    api.getChains().then(setChains).catch((e: Error) => setError(e.message))
    api.getNodes().then((d) => setNodes(d.nodes)).catch((e: Error) => setError(e.message))
  }
  useEffect(() => { load() }, [])
  useEffect(() => {
    if (chains.length > 0 && chainId === '') setChainId(chains[0].id)
  }, [chains, chainId])

  const chainName = (id: string) => chains.find((c) => c.id === id)?.name ?? id
  const builtIn = (id: string) => chains.find((c) => c.id === id)?.rpcUrls ?? []
  const grouped = new Map<string, RpcNode[]>()
  for (const n of nodes) {
    const list = grouped.get(n.chainId) ?? []
    list.push(n)
    grouped.set(n.chainId, list)
  }

  const add = async () => {
    const { node, errors } = validateRpcNodeInput({ chainId, url, label: label || null })
    if (!node) { setError(errors.join(' ')); return }
    const keyed = rpcNodeUrlLooksKeyed(node.url)
    setBusy(true)
    try {
      await api.createNode(node)
      setUrl('')
      setLabel('')
      setNotice(keyed
        ? 'Node added. Heads up: that URL looks like it carries an API key — it will be served to the wallet as a node URL, so make sure the key is meant to be used by the app. The wallet picks it up on its next sync.'
        : 'Node added. The wallet picks it up on its next sync (within ~45s).')
      load()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add node.') }
    setBusy(false)
  }

  const remove = async (n: RpcNode) => {
    try {
      await api.deleteNode(n.id)
      setNotice(`Node removed from ${chainName(n.chainId)}.`)
      load()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not remove node.') }
  }

  const toggle = async (n: RpcNode) => {
    try {
      await api.updateNode(n.id, { enabled: !n.enabled })
      load()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not update node.') }
  }

  const move = async (n: RpcNode, dir: 'up' | 'down') => {
    try {
      await api.updateNode(n.id, { move: dir })
      load()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not move node.') }
  }

  const runTest = async (n: RpcNode) => {
    setTesting((p) => ({ ...p, [n.id]: true }))
    const result = await testNode(n.url)
    setTesting((p) => ({ ...p, [n.id]: false }))
    setTests((p) => ({ ...p, [n.id]: result }))
  }

  return (
    <div>
      <PageHeader title="RPC Nodes" icon={<Server />} sub="Admin-managed RPC endpoints, tried in order when the wallet fetches on-chain history." />
      <p className="muted">
        One node per row, per chain. The wallet tries a chain&apos;s enabled nodes in order when it fetches
        on-chain history — if the first node fails or refuses the lookup, the next one is tried. When a chain
        has no node here, the wallet falls back to the Chain Manager&apos;s single History RPC endpoint and then
        to its built-in public RPCs. A node URL is never a secret: it is served to the wallet as-is.
      </p>

      <div className="card">
        <h2>Add a node</h2>
        <label>Chain</label>
        <select value={chainId} onChange={(e) => setChainId(e.target.value)}>
          {chains.map((c) => (
            <option key={c.id} value={c.id}>{c.name} ({c.id})</option>
          ))}
        </select>
        <label>Node URL</label>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… (an RPC endpoint for this chain)" />
        <label>Label (optional)</label>
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Ankr, QuickNode, self-hosted" />
        <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
          <button className="btn mint" disabled={busy || !chainId} onClick={add}>
            <Plus size={16} /> {busy ? 'Adding…' : 'Add node'}
          </button>
        </div>
      </div>

      {chains.map((c) => {
        const list = grouped.get(c.id) ?? []
        const fallback = builtIn(c.id)
        return (
          <div className="card" key={c.id}>
            <h2>{c.name} <span className="muted" style={{ fontWeight: 400 }}>({c.id})</span></h2>
            <p className="muted" style={{ marginTop: 0 }}>
              {list.length === 0
                ? 'No admin node — the wallet uses its built-in public RPCs for this chain.'
                : `${list.filter((n) => n.enabled).length} of ${list.length} node${list.length === 1 ? '' : 's'} enabled — tried in the order below.`}
              {fallback.length > 0 && ` Built-in fallback: ${fallback.join(', ')}`}
            </p>
            {list.length === 0 ? (
              <p className="muted">Nothing added yet for this chain.</p>
            ) : (
              <div style={{ display: 'grid', gap: 10 }}>
                {list.map((n, i) => {
                  const t = tests[n.id]
                  return (
                    <div key={n.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12 }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                        <div style={{ flex: 1, minWidth: 200 }}>
                          <div style={{ fontWeight: 700, wordBreak: 'break-all' }}>{n.label ?? n.url}</div>
                          {n.label && <div className="muted" style={{ wordBreak: 'break-all' }}>{n.url}</div>}
                          <div className="muted">{n.enabled ? 'Enabled — tried in order' : 'Disabled — skipped by the wallet'}</div>
                          {t && (
                            <div style={{ marginTop: 4 }}>
                              <div style={{ color: t.ok ? 'var(--mint-dark, #059669)' : 'var(--danger, #dc2626)' }}>
                                {t.ok
                                  ? <span><CheckCircle2 size={14} style={{ verticalAlign: -2 }} /> Answered — latest block {t.block?.toLocaleString()} in {t.ms}ms</span>
                                  : <span><XCircle size={14} style={{ verticalAlign: -2 }} /> {t.error} ({t.ms}ms)</span>}
                              </div>
                              {t.ok && t.logsOk === true && (
                                <div style={{ color: 'var(--mint-dark, #059669)' }}>
                                  <CheckCircle2 size={14} style={{ verticalAlign: -2 }} /> History lookups work on this node
                                </div>
                              )}
                              {t.ok && t.logsOk === false && (
                                <div style={{ color: 'var(--danger, #dc2626)' }}>
                                  <XCircle size={14} style={{ verticalAlign: -2 }} /> History lookups refused — {t.logsError}. This node cannot serve History; try another node, or one with a key.
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button className="btn ghost" disabled={testing[n.id]} onClick={() => void runTest(n)} title="Ask the node for its latest block">
                            <Play size={14} /> {testing[n.id] ? 'Testing…' : 'Test'}
                          </button>
                          <button className="btn ghost" disabled={i === 0} onClick={() => void move(n, 'up')} title="Try this node earlier"><ArrowUp size={14} /></button>
                          <button className="btn ghost" disabled={i === list.length - 1} onClick={() => void move(n, 'down')} title="Try this node later"><ArrowDown size={14} /></button>
                          <button className="btn ghost" onClick={() => setEditNode(n)} title="Edit URL / label"><Pencil size={14} /></button>
                          <button className="btn ghost" onClick={() => void toggle(n)} title={n.enabled ? 'Disable this node' : 'Enable this node'}>
                            {n.enabled ? 'Disable' : 'Enable'}
                          </button>
                          <button className="btn ghost" onClick={() => setConfirmRemove(n)} title="Remove this node"><Trash2 size={14} /></button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}

      {editNode && (
        <EditNodeModal node={editNode} onClose={() => setEditNode(null)} onSaved={(m) => { setNotice(m); load() }} onError={setError} />
      )}
      <AlertModal kind="error" message={error || null} onClose={() => setError('')} />
      <AlertModal kind="success" message={notice || null} onClose={() => setNotice('')} />
      <AlertModal
        kind="confirm"
        message={confirmRemove ? `Remove the node ${confirmRemove.label ?? confirmRemove.url} from ${chainName(confirmRemove.chainId)}? The wallet falls back to the next node (or its built-in RPCs).` : null}
        confirmLabel="Remove node"
        onConfirm={() => { if (confirmRemove) void remove(confirmRemove); setConfirmRemove(null) }}
        onClose={() => setConfirmRemove(null)}
      />
    </div>
  )
}
