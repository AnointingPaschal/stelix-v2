import { useEffect, useState } from 'react'
import { Bell, History, Send, Smartphone, Users } from 'lucide-react'
import { api, type NotificationRow, type PushDeviceRow } from '../lib/api'
import type { Chain } from '../lib/types'
import {
  CHAIN_TARGET_CAVEAT,
  NOTIFICATION_TEMPLATES,
  PUSH_BODY_MAX,
  PUSH_TITLE_MAX,
  countTargetDevices,
  targetLabel,
  validateNotificationDraft,
  type NotificationTargetType,
} from '../lib/notifications'
import { LiveNote, PageHeader, SectionTitle } from '../components/ui'
import { AlertModal } from '../components/AlertModal'

export default function Notifications() {
  const [history, setHistory] = useState<NotificationRow[]>([])
  const [devices, setDevices] = useState<PushDeviceRow[]>([])
  const [chains, setChains] = useState<Chain[]>([])
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [targetType, setTargetType] = useState<NotificationTargetType>('all')
  const [wallet, setWallet] = useState('')
  const [chainId, setChainId] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirmSend, setConfirmSend] = useState(false)
  const [busy, setBusy] = useState(false)
  const [togglingId, setTogglingId] = useState<number | null>(null)

  const targetValue = targetType === 'wallet' ? wallet.trim() : targetType === 'chain' ? chainId : undefined
  const deviceCount = countTargetDevices(devices, targetType, targetValue)
  const chainName = chains.find((c) => c.id === chainId)?.name ?? null
  const targetText = targetLabel(targetType, targetValue, chainName)
  const enabledCount = devices.filter((d) => d.enabled === 1).length

  const load = () => {
    api.getNotifications().then(setHistory).catch((e: Error) => setError(e.message))
    api.getPushDevices().then(setDevices).catch((e: Error) => setError(e.message))
    api.getChains().then(setChains).catch(() => { /* chain picker is optional — 'all' still works */ })
  }
  useEffect(load, [])

  const askSend = () => {
    setError('')
    const problem = validateNotificationDraft(title, body, targetType, targetValue)
    if (problem) { setError(problem); return }
    setConfirmSend(true)
  }

  const send = async () => {
    setBusy(true)
    try {
      const r = await api.sendNotification({
        title: title.trim(),
        body: body.trim(),
        targetType,
        targetValue: targetType === 'all' ? undefined : targetValue,
      })
      setNotice(
        `Sent to ${r.sentCount} device${r.sentCount === 1 ? '' : 's'}${r.failedCount ? `, ${r.failedCount} failed` : ''}.`
        + (r.disabledTokens ? ` ${r.disabledTokens} device${r.disabledTokens === 1 ? '' : 's'} stopped receiving pushes and was switched off.` : '')
        + (r.note ? ` ${r.note}` : ''),
      )
      setTitle(''); setBody(''); setWallet(''); setChainId(''); setTargetType('all')
      load()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not send the notification.') }
    setBusy(false)
  }

  const toggleDevice = async (d: PushDeviceRow) => {
    const next = d.enabled === 1 ? false : true
    setTogglingId(d.id)
    try {
      await api.setPushDeviceEnabled(d.id, next)
      setDevices((list) => list.map((x) => (x.id === d.id ? { ...x, enabled: next ? 1 : 0 } : x)))
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not change that device.') }
    setTogglingId(null)
  }

  return (
    <div>
      <PageHeader
        icon={<Bell />}
        title="Notifications"
        sub="Send a push message to the app. Write it the way you'd want to read it on your phone — short and plain. Messages go out straight away."
        pill={<LiveNote />}
      />
      <AlertModal kind="error" message={error} onClose={() => setError('')} />
      <AlertModal kind="success" message={notice} onClose={() => setNotice('')} />
      <AlertModal
        kind="confirm"
        title="Send this notification?"
        message={confirmSend
          ? `“${title.trim()}” — ${body.trim()} · To: ${targetText} · Will send to ${deviceCount} device${deviceCount === 1 ? '' : 's'}.`
          : null}
        confirmLabel="Send notification"
        onConfirm={() => { void send() }}
        onClose={() => setConfirmSend(false)}
      />

      <div className="card">
        <SectionTitle icon={<Send />}>Templates</SectionTitle>
        <p className="muted" style={{ marginTop: 0 }}>
          Tap one to fill in the title and message below — then edit it however you like before sending.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {NOTIFICATION_TEMPLATES.map((t) => (
            <button
              key={t.id}
              className="btn ghost"
              style={{ minHeight: 38 }}
              onClick={() => { setTitle(t.title); setBody(t.body) }}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="card">
        <SectionTitle icon={<Send />}>Compose</SectionTitle>
        <label>Title</label>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value.slice(0, PUSH_TITLE_MAX))}
          placeholder="e.g. Your lock hit its target"
          autoComplete="off"
        />
        <p className="field-hint">{title.length}/{PUSH_TITLE_MAX} characters</p>
        <label>Message</label>
        <textarea
          rows={3}
          value={body}
          onChange={(e) => setBody(e.target.value.slice(0, PUSH_BODY_MAX))}
          placeholder="Write it the way you'd want to read it on your phone — short and plain."
        />
        <p className="field-hint">{body.length}/{PUSH_BODY_MAX} characters</p>
        <label>Who gets it</label>
        <select value={targetType} onChange={(e) => { setTargetType(e.target.value as NotificationTargetType); setWallet(''); setChainId('') }}>
          <option value="all">All devices</option>
          <option value="wallet">One wallet address</option>
          <option value="chain">One chain</option>
        </select>
        {targetType === 'wallet' && (
          <>
            <label>Wallet address</label>
            <input
              value={wallet}
              onChange={(e) => setWallet(e.target.value.trim())}
              placeholder="0x… (the full wallet address)"
              autoComplete="off"
            />
          </>
        )}
        {targetType === 'chain' && (
          <>
            <label>Chain</label>
            <select value={chainId} onChange={(e) => setChainId(e.target.value)}>
              <option value="">Pick a chain…</option>
              {chains.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <p className="field-hint">{CHAIN_TARGET_CAVEAT}</p>
          </>
        )}
        <p className="field-hint">
          Will reach {deviceCount} device{deviceCount === 1 ? '' : 's'}
          {devices.length === 0 ? ' — no devices registered yet' : ` (${enabledCount} of ${devices.length} registered devices have notifications on)`}.
        </p>
        <div style={{ maxWidth: 300, margin: '14px auto 4px', border: '1px solid var(--border)', borderRadius: 24, padding: 10, background: '#0B1220' }}>
          <div style={{ background: '#fff', borderRadius: 14, padding: 12 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <img src="/logo.png" alt="" style={{ width: 22, height: 22, borderRadius: 6 }} />
              <b style={{ fontSize: 12, color: '#0B1220' }}>Stelix · now</b>
            </div>
            <p style={{ fontWeight: 700, margin: '8px 0 2px', fontSize: 14, color: '#0B1220', overflowWrap: 'break-word' }}>
              {title.trim() || 'Your title shows here'}
            </p>
            <p style={{ margin: 0, fontSize: 13, color: '#475569', overflowWrap: 'break-word' }}>
              {body.trim() || 'Your message shows here.'}
            </p>
          </div>
        </div>
        <p className="field-hint" style={{ textAlign: 'center' }}>Preview — how it looks on a phone.</p>
        <button className="btn mint block" style={{ marginTop: 12 }} onClick={askSend} disabled={busy}>
          <Send />{busy ? 'Sending…' : 'Review & send'}
        </button>
      </div>

      <div className="card">
        <SectionTitle icon={<History />}>Sent</SectionTitle>
        {history.length === 0 ? (
          <p className="empty"><History /><br />No notifications sent yet.</p>
        ) : (
          history.map((n) => (
            <div className="row-item" key={n.id}>
              <div className="row-icon"><Bell /></div>
              <div className="row-body">
                <b>{n.title}</b>
                <p className="muted">{n.body}</p>
                <p className="muted small">
                  {targetLabel(n.target_type, n.target_value)} · {n.status} · {n.sent_count} sent{n.failed_count ? `, ${n.failed_count} failed` : ''} · {n.created_at}
                </p>
              </div>
              <div className="row-end">
                <span className={'pill ' + (n.status === 'sent' ? 'pill-live' : 'pill-grey')}>{n.status}</span>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="card">
        <SectionTitle icon={<Users />}>Registered devices</SectionTitle>
        {devices.length === 0 ? (
          <p className="empty"><Smartphone /><br />No devices registered yet. A device appears here once the app is opened with notifications allowed.</p>
        ) : (
          devices.map((d) => (
            <div className="row-item" key={d.id}>
              <div className="row-icon"><Smartphone /></div>
              <div className="row-body">
                <b>{d.platform || 'Unknown device'}</b>
                <p className="muted">Token: <span className="kbd">{d.expo_push_token}</span></p>
                <p className="muted small">
                  {d.wallet_address ? `Wallet ${d.wallet_address} · ` : ''}{d.app_version ? `v${d.app_version} · ` : ''}Last seen {d.last_seen_at ?? d.created_at}
                </p>
              </div>
              <div className="row-end">
                <label className="check-row" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={d.enabled === 1}
                    disabled={togglingId === d.id}
                    onChange={() => { void toggleDevice(d) }}
                    aria-label={`Notifications ${d.enabled === 1 ? 'on' : 'off'} for device ${d.id}`}
                  />
                  <span className="muted small">{d.enabled === 1 ? 'On' : 'Off'}</span>
                </label>
              </div>
            </div>
          ))
        )}
        <p className="field-hint">Only part of each push token is shown here — the full token is never displayed. Switching a device off stops it receiving pushes; it stays registered.</p>
      </div>
    </div>
  )
}
