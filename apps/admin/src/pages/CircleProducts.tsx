import { useEffect, useState } from 'react'
import { ArrowLeftRight, Bitcoin, Coins, Hexagon, ToggleLeft, TrendingUp, Users, Wallet } from 'lucide-react'
import { api, type CircleProducts } from '../lib/api'
import { PageHeader, SectionTitle } from '../components/ui'
import { AlertModal } from '../components/AlertModal'

interface ProductDef {
  key: keyof CircleProducts
  icon: React.ReactNode
  title: string
  body: string
  hint: string
}

const PRODUCT_DEFS: ProductDef[] = [
  {
    key: 'gateway',
    icon: <Wallet />,
    title: 'Gateway — one balance, every chain',
    body: 'The unified USDC balance in the Circle wallet: “One balance, every chain” (add from Arc), “Use your dollars anywhere” (send to Arc, Ethereum, Base, Polygon or Arbitrum) and the 7-day withdrawal. Switching it off hides the whole Gateway section in the Circle wallet — the wallet itself, its Arc USDC balance and sending on Arc are untouched.',
    hint: 'Off hides the Gateway cards in the Circle wallet within ~45s.',
  },
  {
    key: 'bridge',
    icon: <ArrowLeftRight />,
    title: 'CCTP / Bridge — USDC mode',
    body: 'Circle’s USDC burn-and-mint mode in the Bridge tab (USDC only, between the Circle-supported chains). Switching it off hides the USDC mode — the normal bridge for any token (LI.FI) is not a Circle product and stays exactly as it is.',
    hint: 'Off leaves the Bridge tab on the normal bridge within ~45s.',
  },
  {
    key: 'eurc',
    icon: <Coins />,
    title: 'EURC — default Circle token',
    body: 'EURC in the Circle wallet’s default token list (and the custodial Arc view, which shares the list). Switching it off removes the EURC row — a EURC balance a user already holds still shows through the registry / import path, it is only the default listing that goes.',
    hint: 'Off removes EURC from the default list within ~45s.',
  },
  {
    key: 'cirbtc',
    icon: <Bitcoin />,
    title: 'cirBTC — default Circle token',
    body: 'cirBTC (Circle Wrapped Bitcoin) in the Circle wallet’s default token list (and the custodial Arc view, which shares the list). Switching it off removes the cirBTC row — a cirBTC balance a user already holds still shows through the registry / import path.',
    hint: 'Off removes cirBTC from the default list within ~45s.',
  },
  {
    key: 'usycYield',
    icon: <TrendingUp />,
    title: 'USYC yield — eligible institutions only',
    body: 'This switch is the SAME switch as the USYC yield gate on the Circle page — it is shown here so every Circle product is in one place, not a second copy. Switching it on only reveals the yield section in the Circle wallet; the section itself reports USYC as unavailable, with no yield figure and no buy / redeem action. USYC is institutional-only (non-US persons, qualified-purchaser, $100,000 minimum, allowlist-gated) and there is no subscribe flow in the app. The full explanation lives on the Circle page.',
    hint: 'On shows the yield section (which reports unavailable). Off hides it.',
  },
  {
    key: 'arc',
    icon: <Hexagon />,
    title: 'ARC token — not launched yet',
    body: 'This switch is the SAME switch as the ARC token gate on the Circle page — it is shown here so every Circle product is in one place, not a second copy. The wallet lists ARC only when this switch is on AND a valid contract address is saved on the Circle page; the address itself is set there, not here. ARC has not launched and no official address is published yet.',
    hint: 'On with no address saved does nothing — ARC stays unlisted until an address is saved on the Circle page.',
  },
  {
    key: 'socialLogin',
    icon: <Users />,
    title: 'Social login — Google, Apple, Facebook together',
    body: 'Switches Google, Apple and Facebook sign-in on or off TOGETHER. The per-method switches stay on the Circle page for fine-tuning, and PIN + email one-time code are untouched by this switch. Every method still needs its own setup in Circle Console plus its native setup (google-services.json for Google, a Services ID for Apple, a Facebook App ID for Facebook) — switching a method on here without that setup offers a sign-in that fails on the phone, and the wallet then hides that method instead of retrying. Any sign-in added here needs a fresh prebuild / EAS build before it works on a phone.',
    hint: 'On turns Google, Apple and Facebook on together; off turns all three off together.',
  },
]

export default function CircleProducts() {
  const [products, setProducts] = useState<CircleProducts>({
    gateway: true,
    bridge: true,
    eurc: true,
    cirbtc: true,
    usycYield: false,
    arc: false,
    socialLogin: false,
  })
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const load = async () => {
    setError('')
    try {
      const p = await api.getCircleProducts()
      setProducts(p)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load Circle products.')
    }
  }
  useEffect(() => { load() }, [])

  const save = async (key: keyof CircleProducts) => {
    setError('')
    setNotice('')
    setBusyKey(key)
    try {
      const value = products[key]
      let saved: CircleProducts
      if (key === 'usycYield') {
        const s = await api.saveCircleUsycYieldSettings({ enabled: value })
        saved = { ...products, usycYield: s.enabled }
      } else if (key === 'arc') {
        const s = await api.saveCircleArcSettings({ enabled: value })
        saved = { ...products, arc: s.enabled }
      } else if (key === 'socialLogin') {
        const s = await api.saveCircleAuthMethods({ google: value, apple: value, facebook: value })
        saved = { ...products, socialLogin: s.google || s.apple || s.facebook }
      } else {
        saved = await api.saveCircleProducts({ [key]: value })
      }
      setProducts(saved)
      const def = PRODUCT_DEFS.find((d) => d.key === key)
      setNotice(
        saved[key]
          ? `${def?.title ?? key} switched on — the wallet picks it up on its next sync, within ~45s.`
          : `${def?.title ?? key} switched off — the wallet hides / disables it on its next sync, within ~45s.`,
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the product switch.')
    }
    setBusyKey(null)
  }

  return (
    <div>
      <PageHeader
        icon={<ToggleLeft />}
        title="Circle Products"
        sub="One switch per Circle product. A switched-off product is hidden or disabled in the wallet within ~45s of saving. USYC yield, ARC token and social login reuse the switches on the Circle page — this page shows the same switches, it never keeps a second copy of them."
      />
      <AlertModal kind="error" message={error} onClose={() => setError('')} />
      <AlertModal kind="success" message={notice} onClose={() => setNotice('')} />

      {PRODUCT_DEFS.map((def) => (
        <div className="card" key={def.key}>
          <SectionTitle icon={def.icon}>{def.title}</SectionTitle>
          <p className="muted">{def.body}</p>
          <label className="check-row">
            <input
              type="checkbox"
              checked={products[def.key]}
              onChange={(e) => setProducts({ ...products, [def.key]: e.target.checked })}
            />
            {products[def.key] ? 'On' : 'Off'} in the wallet
          </label>
          <p className="field-hint">
            Current state: <b>{products[def.key] ? 'On' : 'Off'}</b>. {def.hint}
          </p>
          <button className="btn mint block" onClick={() => save(def.key)} disabled={busyKey !== null}>
            {def.icon}{busyKey === def.key ? 'Saving…' : `Save ${def.title.split(' — ')[0]}`}
          </button>
        </div>
      ))}
    </div>
  )
}
