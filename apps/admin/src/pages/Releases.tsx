import { useEffect, useState } from 'react'
import { CheckCircle2, Inbox, Package, Pencil, Send, Trash2, X } from 'lucide-react'
import { api } from '../lib/api'
import { LiveNote, PageHeader, SectionTitle } from '../components/ui'
import { AlertModal } from '../components/AlertModal'

type Release = { id: number; version: string; notes: string | null; url: string | null; force: number; created_at: string }

/** Centred edit modal (same .alert-overlay + .modal-card pattern as
 *  the Tokens page edit modal): prefilled with the release's current
 *  version / notes / URL / force flag; saving updates it in place. */
function EditReleaseModal({ release, onClose, onSaved, onError }: {
  release: Release
  onClose: () => void
  onSaved: (message: string) => void
  onError: (message: string) => void
}) {
  const [version, setVersion] = useState(release.version)
  const [notes, setNotes] = useState(release.notes ?? '')
  const [url, setUrl] = useState(release.url ?? '')
  const [force, setForce] = useState(release.force === 1)
  const [saving, setSaving] = useState(false)

  const save = async () => {
    const v = version.trim()
    const u = url.trim()
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(v)) { onError('Version must look like X.Y.Z (e.g. 2.1.0).'); return }
    if (!/^https?:\/\/.+/.test(u)) { onError('URL must be an http(s) link to the new build.'); return }
    setSaving(true)
    try {
      await api.updateRelease(release.id, { version: v, notes: notes.trim() || null, url: u, force })
      onSaved(`Release v${v} updated. The mobile app picks it up on its next sync.`)
      onClose()
    } catch (e) { onError(e instanceof Error ? e.message : 'Could not update release.') }
    setSaving(false)
  }

  return (
    <div className="alert-overlay" role="dialog" aria-modal="true" aria-label={`Edit release v${release.version}`} onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <button className="alert-close" onClick={onClose} aria-label="Close"><X /></button>
        <h3>Edit release — v{release.version}</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Published {release.created_at}. Saving updates this release in place — the latest release is what the wallet is served on its next sync.
        </p>
        <label>Version</label>
        <input value={version} onChange={(e) => setVersion(e.target.value)} placeholder="e.g. 2.1.0" />
        <label>What&apos;s new (optional)</label>
        <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Short notes shown in the update prompt." />
        <label>Download URL</label>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… link to the new build" />
        <label className="check-row">
          <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
          Force update — users cannot dismiss this prompt
        </label>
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

export default function Releases() {
  const [rows, setRows] = useState<Release[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [version, setVersion] = useState('')
  const [notes, setNotes] = useState('')
  const [url, setUrl] = useState('')
  const [force, setForce] = useState(false)
  const [busy, setBusy] = useState(false)
  const [editRelease, setEditRelease] = useState<Release | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<Release | null>(null)

  const load = () => { api.getReleases().then((d) => setRows(d.releases)).catch((e: Error) => setError(e.message)) }
  useEffect(() => { load() }, [])

  const publish = async () => {
    setError(''); setNotice('')
    const v = version.trim()
    const u = url.trim()
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(v)) { setError('Version must look like X.Y.Z (e.g. 2.1.0).'); return }
    if (!/^https?:\/\/.+/.test(u)) { setError('URL must be an http(s) link to the new build.'); return }
    setBusy(true)
    try {
      await api.publishRelease({ version: v, notes: notes.trim() || null, url: u, force })
      setNotice(`Release ${v} published. The mobile app shows it as an update prompt on its next sync.`)
      setVersion(''); setNotes(''); setUrl(''); setForce(false)
      load()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not publish release.') }
    setBusy(false)
  }

  const remove = async (r: Release) => {
    setError(''); setNotice('')
    try {
      await api.deleteRelease(r.id)
      // Deleting the live release falls back cleanly: with no rows left
      // /api/sync serves appUpdate: null ("no release"); otherwise the
      // next-newest release becomes the live one.
      setNotice(rows.length === 1
        ? `Release v${r.version} deleted. No release is served now — the app shows no update prompt until a new one is published.`
        : `Release v${r.version} deleted.`)
      load()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not delete release.') }
  }

  return (
    <div>
      <PageHeader
        icon={<Package />}
        title="Releases"
        sub="Publish a new version of the Stelix app. The latest release is served to the wallet in the next sync and shown as an update prompt when it is newer than the version on the phone."
        pill={<LiveNote />}
      />
      <AlertModal kind="error" message={error} onClose={() => setError('')} />
      <AlertModal kind="success" message={notice} onClose={() => setNotice('')} />
      <AlertModal
        kind="confirm"
        title="Delete this release?"
        message={confirmRemove
          ? (confirmRemove.id === rows[0]?.id
            ? (rows.length > 1
              ? `Delete v${confirmRemove.version}? It is the live release — the next-newest release becomes live instead.`
              : `Delete v${confirmRemove.version}? It is the only release — after deleting, the app shows no update prompt until a new release is published.`)
            : `Delete v${confirmRemove.version}? The live release is not affected.`)
          : null}
        confirmLabel="Delete"
        onConfirm={() => { if (confirmRemove) void remove(confirmRemove) }}
        onClose={() => setConfirmRemove(null)}
      />
      {editRelease && (
        <EditReleaseModal
          release={editRelease}
          onClose={() => setEditRelease(null)}
          onSaved={(m) => { setNotice(m); load() }}
          onError={setError}
        />
      )}
      <div className="card">
        <SectionTitle icon={<Package />}>Publish a release</SectionTitle>
        <label>Version</label><input value={version} onChange={(e) => setVersion(e.target.value)} placeholder="e.g. 2.1.0" />
        <label>What&apos;s new (optional)</label><textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Short notes shown in the update prompt, e.g. Faster locks and a new chart." />
        <label>Download URL</label><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… link to the new build" />
        <label className="check-row">
          <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
          Force update — users cannot dismiss this prompt
        </label>
        <button className="btn mint block" style={{ marginTop: 16 }} onClick={publish} disabled={busy}>
          <Send />{busy ? 'Publishing…' : 'Publish release'}
        </button>
      </div>
      <div className="card">
        <SectionTitle icon={<Inbox />}>Published</SectionTitle>
        {rows.length === 0 ? (
          <p className="empty"><Inbox /><br />No releases yet.</p>
        ) : (
          rows.map((r) => (
            <div className="row-item" key={r.id}>
              <div className="row-icon"><Package /></div>
              <div className="row-body">
                <b>v{r.version}{r.force === 1 ? ' · Forced' : ''}</b>
                {r.notes ? <p className="muted">{r.notes}</p> : null}
                <p className="muted small">{r.url ?? ''} · {r.created_at}</p>
              </div>
              <div className="row-end">
                {r.id === rows[0].id ? <span className="pill pill-live"><span className="dot" />Live</span> : null}
                <button className="btn ghost" style={{ marginLeft: 8 }} onClick={() => setEditRelease(r)}><Pencil />Edit</button>
                <button className="btn ghost" style={{ marginLeft: 8 }} onClick={() => setConfirmRemove(r)}><Trash2 />Delete</button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
