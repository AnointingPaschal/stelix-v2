import { useEffect, useState } from 'react'
import { CheckCircle2, Coins, KeyRound, RefreshCw, ShieldCheck, Wallet, Wrench } from 'lucide-react'
import { Link } from 'react-router-dom'
import { getAddress } from 'ethers'
import { api, type CircleConfigStatus, type CircleSignInCredentialsAdmin } from '../lib/api'
import { CIRCLE_GAS_STATION } from '../lib/circle'
import { validateCircleCredentialsInput } from '../lib/circleCredentials'
import { validateCircleArcSettingsInput, validateCircleUsycYieldSettingsInput } from '../lib/circleTokens'
import { LiveNote, PageHeader, SectionTitle } from '../components/ui'
import { AlertModal } from '../components/AlertModal'

function StatusRow({ label, ok, detail }: { label: string; ok: boolean | null; detail: string }) {
  const text = ok === null ? 'Not checked' : ok ? 'Yes' : 'No'
  const pill = ok === true ? 'pill-live' : 'pill-grey'
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
      <span style={{ minWidth: 180 }}>{label}</span>
      <span className={`pill ${pill}`}>{text}</span>
      <span className="muted" style={{ flex: '1 1 200px' }}>{detail}</span>
    </div>
  )
}

export default function Circle() {
  const [status, setStatus] = useState<CircleConfigStatus | null>(null)
  const [appId, setAppId] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  // ARC token gate — the switch + the official ARC contract address.
  // ARC has NOT launched yet: the wallet lists ARC only when the switch
  // is on AND a valid address is saved here.
  const [arcEnabled, setArcEnabled] = useState(false)
  const [arcAddress, setArcAddress] = useState('')
  const [arcBusy, setArcBusy] = useState(false)
  // USYC yield gate (Item 5) — the single switch. On reveals the
  // yield section in the Circle wallet; the section itself reports
  // USYC as unavailable (no yield figure, no buy / redeem flow) —
  // USYC is institutional-only and no allowlist check can be verified.
  const [usycYieldEnabled, setUsycYieldEnabled] = useState(false)
  const [usycYieldBusy, setUsycYieldBusy] = useState(false)
  // Sign-in methods — the five flags that mirror Circle Console
  // (PIN only until the admin enables more). The wallet renders only
  // the methods switched on here.
  const [authMethods, setAuthMethods] = useState({ pin: true, google: false, apple: false, facebook: false, emailOtp: false })
  const [authBusy, setAuthBusy] = useState(false)
  // Sign-in credentials (Task 3) — the values each method needs,
  // recorded here instead of living only in native config files /
  // env vars. Public identifiers in admin_settings; the two secrets
  // in the encrypted api_keys store (never returned — the page shows
  // only "saved" / "not saved"). See src/lib/circleCredentials.ts
  // for what each field can and cannot do (build-time vs runtime).
  const [credentials, setCredentials] = useState<CircleSignInCredentialsAdmin | null>(null)
  const [credGoogle, setCredGoogle] = useState('')
  const [credFacebookAppId, setCredFacebookAppId] = useState('')
  const [credFacebookClientToken, setCredFacebookClientToken] = useState('')
  const [clearFacebookClientToken, setClearFacebookClientToken] = useState(false)
  const [credApple, setCredApple] = useState('')
  const [credSmtpHost, setCredSmtpHost] = useState('')
  const [credSmtpPort, setCredSmtpPort] = useState('')
  const [credSmtpUsername, setCredSmtpUsername] = useState('')
  const [credSmtpPassword, setCredSmtpPassword] = useState('')
  const [clearSmtpPassword, setClearSmtpPassword] = useState(false)
  const [credBusy, setCredBusy] = useState(false)

  const load = async (showTesting = false) => {
    setError('')
    if (showTesting) setTesting(true)
    try {
      const s = await api.getCircleConfig()
      setStatus(s)
      if (s.appIdMasked) setAppId('')
      if (s.authMethods) setAuthMethods(s.authMethods)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load Circle status.') }
    try {
      const arc = await api.getCircleArcSettings()
      setArcEnabled(arc.enabled)
      setArcAddress(arc.address ?? '')
    } catch { /* ARC gate stays at its defaults until it loads. */ }
    try {
      const usycYield = await api.getCircleUsycYieldSettings()
      setUsycYieldEnabled(usycYield.enabled)
    } catch { /* USYC yield gate stays off until it loads. */ }
    try {
      const auth = await api.getCircleAuthMethods()
      setAuthMethods(auth)
    } catch { /* Sign-in methods stay at their defaults until they load. */ }
    try {
      const creds = await api.getCircleCredentials()
      setCredentials(creds)
      setCredGoogle(creds.googleWebClientId ?? '')
      setCredFacebookAppId(creds.facebookAppId ?? '')
      setCredApple(creds.appleServicesId ?? '')
      setCredSmtpHost(creds.smtpHost ?? '')
      setCredSmtpPort(creds.smtpPort !== null ? String(creds.smtpPort) : '')
      setCredSmtpUsername(creds.smtpUsername ?? '')
    } catch { /* Credentials stay blank until they load. */ }
    setTesting(false)
  }
  useEffect(() => { load() }, [])

  const save = async () => {
    setError(''); setNotice('')
    if (!appId.trim()) { setError('Paste your Circle App ID first — find it in the Circle Console under Web3 Services.'); return }
    setBusy(true)
    try {
      const r = await api.saveCircleAppId(appId.trim())
      setNotice(`Circle App ID saved (${r.appIdMasked ?? 'masked'}). The App ID is public, not a secret — the API key stays a Wrangler secret and is never shown here.`)
      setAppId('')
      load()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the App ID.') }
    setBusy(false)
  }

  const saveArc = async () => {
    setError(''); setNotice('')
    // EIP-55 checksum: getAddress accepts all-lower / all-upper input
    // and returns the checksummed form; a mixed-case address with a bad
    // checksum throws, so it is never saved.
    let addr = arcAddress.trim()
    if (addr !== '') {
      try { addr = getAddress(addr) } catch {
        setError('ARC contract address must be a valid checksummed 0x address (0x + 40 hex characters) — check it and try again, or leave it blank to clear it.')
        return
      }
    }
    const { settings, errors } = validateCircleArcSettingsInput({
      enabled: arcEnabled,
      address: addr === '' ? null : addr,
    })
    if (!settings) { setError(errors[0] ?? 'Could not save the ARC settings.'); return }
    setArcBusy(true)
    try {
      const saved = await api.saveCircleArcSettings(settings)
      setArcEnabled(saved.enabled)
      setArcAddress(saved.address ?? '')
      setNotice(
        saved.enabled && saved.address
          ? 'ARC is switched on — the wallet lists ARC in the Circle wallet on its next sync, within ~45s.'
          : saved.address
            ? 'ARC contract address saved, switch still off — the wallet does not list ARC until you switch it on.'
            : 'ARC is off and no address is saved — the wallet does not list ARC.',
      )
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the ARC settings.') }
    setArcBusy(false)
  }

  const saveUsycYield = async () => {
    setError(''); setNotice('')
    const { settings, errors } = validateCircleUsycYieldSettingsInput({ enabled: usycYieldEnabled })
    if (!settings) { setError(errors[0] ?? 'Could not save the USYC yield settings.'); return }
    setUsycYieldBusy(true)
    try {
      const saved = await api.saveCircleUsycYieldSettings(settings)
      setUsycYieldEnabled(saved.enabled)
      setNotice(
        saved.enabled
          ? 'USYC yield section switched on — the Circle wallet shows the section on its next sync, within ~45s. The section reports USYC as unavailable: it shows no yield figure and offers no buy / redeem, because USYC is institutional-only and this wallet has not been confirmed approved for it.'
          : 'USYC yield section switched off — the Circle wallet shows nothing new; the USYC row keeps its “not available yet” note.',
      )
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the USYC yield settings.') }
    setUsycYieldBusy(false)
  }

  const saveAuth = async () => {
    setError(''); setNotice('')
    setAuthBusy(true)
    try {
      const saved = await api.saveCircleAuthMethods(authMethods)
      setAuthMethods(saved)
      const on = (Object.keys(saved) as (keyof typeof saved)[]).filter((k) => saved[k])
      setNotice(
        on.length === 0
          ? 'All sign-in methods are off — the wallet shows no Circle sign-in method until you switch one on.'
          : `Sign-in methods saved — on: ${on.join(', ')}. The wallet picks them up within ~45s. Only switch a method on once it is enabled in Circle Console with its native setup in place.`,
      )
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the sign-in methods.') }
    setAuthBusy(false)
  }

  const saveCredentials = async () => {
    setError(''); setNotice('')
    const { settings, errors } = validateCircleCredentialsInput({
      googleWebClientId: credGoogle,
      facebookAppId: credFacebookAppId,
      appleServicesId: credApple,
      smtpHost: credSmtpHost,
      smtpPort: credSmtpPort,
      smtpUsername: credSmtpUsername,
      ...(credFacebookClientToken ? { facebookClientToken: credFacebookClientToken } : {}),
      ...(clearFacebookClientToken ? { clearFacebookClientToken: true } : {}),
      ...(credSmtpPassword ? { smtpPassword: credSmtpPassword } : {}),
      ...(clearSmtpPassword ? { clearSmtpPassword: true } : {}),
    })
    if (!settings) { setError(errors[0] ?? 'Could not save the credentials.'); return }
    setCredBusy(true)
    try {
      const saved = await api.saveCircleCredentials(settings)
      setCredentials(saved)
      setCredGoogle(saved.googleWebClientId ?? '')
      setCredFacebookAppId(saved.facebookAppId ?? '')
      setCredApple(saved.appleServicesId ?? '')
      setCredSmtpHost(saved.smtpHost ?? '')
      setCredSmtpPort(saved.smtpPort !== null ? String(saved.smtpPort) : '')
      setCredSmtpUsername(saved.smtpUsername ?? '')
      setCredFacebookClientToken('')
      setCredSmtpPassword('')
      setClearFacebookClientToken(false)
      setClearSmtpPassword(false)
      setNotice('Sign-in credentials saved. Public identifiers reach the wallet within ~45s; secrets are stored encrypted and are never shown back. Remember: these fields RECORD the values — Google still needs google-services.json / GoogleService-Info.plist plus a fresh build, Facebook still needs its App ID / Client Token as build env vars, and the same values must be pasted in Circle Console.')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the credentials.') }
    setCredBusy(false)
  }

  return (
    <div>
      <PageHeader
        icon={<Wallet />}
        title="Circle Wallets"
        sub="Circle User-Controlled Wallets on Arc — the optional Arc wallet next to self-custody. Non-custodial MPC: the backend creates a challenge, the mobile SDK executes it, and the user approves with their PIN. The backend never holds a user key share and never signs for a user."
        pill={<LiveNote />}
      />
      <AlertModal kind="error" message={error} onClose={() => setError('')} />
      <AlertModal kind="success" message={notice} onClose={() => setNotice('')} />

      <div className="grid grid2">
        <div className="card">
          <SectionTitle icon={<KeyRound />}>Setup status</SectionTitle>
          {status === null ? (
            <p className="muted">Loading Circle status…</p>
          ) : (
            <>
              <StatusRow label="API key configured" ok={status.apiKeyConfigured} detail={status.apiKeySource === 'stored' ? 'Saved on the API Keys page as “circle” — it takes precedence over the Pages secret.' : status.apiKeyConfigured ? 'Set as the CIRCLE_API_KEY Wrangler secret.' : 'Not set — save a key named “circle” on the API Keys page, or use the command below.'} />
              <StatusRow label="App ID saved" ok={status.appIdConfigured} detail={status.appIdMasked ? `Saved as ${status.appIdMasked} (masked — the full ID is never shown).` : 'Not saved yet.'} />
              <StatusRow label="Circle reachable" ok={status.circleReachable} detail={status.circleReachable ? 'The harmless entity-config read succeeded.' : status.circleError ?? 'Not checked — set the API key first.'} />
              <StatusRow label="Saved App ID matches Circle" ok={status.circleAppIdMatches} detail={status.circleAppIdMatches === null ? 'Circle reports an App ID only once the key is set.' : status.circleAppIdMatches ? 'Matches the App ID Circle reports for this key.' : 'MISMATCH — the saved App ID is not the one Circle reports for this key. Re-check the Console value.'} />
              <StatusRow label="Vault deployed" ok={status.vaultDeployed} detail={status.vaultDeployed ? 'A StelixVault is registered — lock challenges can target it.' : 'No vault deployed anywhere yet — lock (executeContract) challenges are refused until one is deployed and registered.'} />
              <p className="field-hint">{status.note}</p>
              <button className="btn block" onClick={() => load(true)} disabled={testing}>
                <RefreshCw />{testing ? 'Testing…' : 'Test connection (harmless read)'}
              </button>
            </>
          )}
        </div>

        <div className="card">
          <SectionTitle icon={<Wallet />}>Circle App ID</SectionTitle>
          <label>App ID (public — not a secret)</label>
          <input
            value={appId}
            onChange={(e) => setAppId(e.target.value)}
            placeholder="d15deb9f-8d3c-5c06-be01-de05897d30ea"
            autoComplete="off"
          />
          <p className="field-hint">
            Find it in the Circle Console under Web3 Services. It is a public identifier the mobile SDK needs to initialise — paste it here, never the API key. The App ID the user supplied on 2026-11-27 (shown above) is already the default for fresh databases — migration 0010 seeds it into D1 — so on a fresh database this field is only needed to change it. The API key is saved on the API Keys page (name it “circle”) or set as a Wrangler secret:
          </p>
          <p className="field-hint"><code>wrangler pages secret put CIRCLE_API_KEY --project-name stelix-admin</code></p>
          <button className="btn mint block" onClick={save} disabled={busy}>
            <KeyRound />{busy ? 'Saving…' : 'Save App ID'}
          </button>
        </div>
      </div>

      <div className="card">
        <SectionTitle icon={<Coins />}>ARC token — not launched yet</SectionTitle>
        <p className="muted">
          ARC has not launched: Circle minted ARC at genesis but has not published a contract
          address. The wallet lists ARC in the Circle wallet only when the switch below is on
          AND a valid contract address is saved here. Until then ARC does not appear at all —
          USDC, EURC and cirBTC are the default Circle tokens. When ARC launches, paste
          the official ARC contract address from the Circle / Arc docs (never a guessed address)
          and switch it on — the wallet picks it up on its next sync, within ~45s.
        </p>
        <label className="check-row">
          <input type="checkbox" checked={arcEnabled} onChange={(e) => setArcEnabled(e.target.checked)} />
          List ARC in the Circle wallet
        </label>
        <label>ARC contract address (0x — from the Circle / Arc docs at launch, blank = not set)</label>
        <input
          value={arcAddress}
          onChange={(e) => setArcAddress(e.target.value)}
          placeholder="0x… (blank = not set)"
          autoComplete="off"
        />
        <p className="field-hint">
          Current state: <b>{arcEnabled ? 'On' : 'Off'}</b>
          {arcAddress ? ` — address saved (${arcAddress.slice(0, 10)}…${arcAddress.slice(-4)})` : ' — no address saved'}.
          Switching on with no address saved does nothing in the wallet: ARC stays unlisted
          until a valid address is saved.
        </p>
        <button className="btn mint block" onClick={saveArc} disabled={arcBusy}>
          <Coins />{arcBusy ? 'Saving…' : 'Save ARC settings'}
        </button>
      </div>

      <div className="card">
        <SectionTitle icon={<Coins />}>USYC yield — eligible institutions only</SectionTitle>
        <p className="muted">
          USYC is shares in the Hashnote International Short Duration Yield Fund (short-duration
          US Treasuries), issued by Circle International Bermuda Ltd. It is open to eligible
          institutions only — non-US persons under Regulation S, qualified-purchaser
          certification, Circle Mint or Hashnote onboarding, a $100,000 minimum investment —
          and only wallets allowlisted for it (Entitlements contract
          0xb69ecb156Dc0028198028c501340d5367845ca72) can hold, buy or redeem it. The Teller
          contract (0x51A8CE47dC08ba5CD19c7aa84EA6fD6664f60f9b) mints and redeems USYC for USDC
          once a wallet is allowlisted. The switch below only reveals the yield section in the
          Circle wallet — the section itself reports USYC as unavailable, with no yield figure
          and no buy / redeem action. There is no subscribe flow in the app: a wallet that has
          not been allowlisted cannot complete one (the Teller calls revert), and the app cannot
          verify allowlisting on-chain — no read method for the Entitlements contract is published
          in the Arc, Circle or Hashnote docs, and the Oracle that streams the price publishes its
          address only, so no yield number is shown either. Do not switch this on expecting yield
          to appear: it only shows the section stating it is unavailable.
        </p>
        <label className="check-row">
          <input type="checkbox" checked={usycYieldEnabled} onChange={(e) => setUsycYieldEnabled(e.target.checked)} />
          Show the USYC yield section in the Circle wallet
        </label>
        <p className="field-hint">
          Current state: <b>{usycYieldEnabled ? 'On' : 'Off'}</b>.
          {usycYieldEnabled
            ? ' The wallet shows the yield section, which reports USYC as unavailable.'
            : ' The wallet shows nothing new — the USYC row keeps its “not available yet” note.'}
          {' '}The wallet picks the change up on its next sync, within ~45s.
        </p>
        <button className="btn mint block" onClick={saveUsycYield} disabled={usycYieldBusy}>
          <Coins />{usycYieldBusy ? 'Saving…' : 'Save USYC yield settings'}
        </button>
      </div>

      <div className="card">
        <SectionTitle icon={<KeyRound />}>Sign-in methods — mirror Circle Console</SectionTitle>
        <p className="muted">
          The wallet offers only the methods switched on here. PIN is the default — a wallet
          with no seed phrase that the user approves with a Circle PIN. Google, Apple and
          Facebook sign in through the provider on the phone; email sends a one-time code
          to the address. These switches must match exactly what is enabled in Circle
          Console under Wallets → User-Controlled → Configurator → Authentication Methods —
          there is no way for the wallet to check Console itself. Switching a method on
          here without the matching Console setup (and its native setup — google-services.json
          for Google, a Services ID for Apple, a Facebook App ID for Facebook, an SMTP
          provider for email) offers a sign-in that fails on the phone, and the wallet
          then hides that method instead of retrying.
        </p>
        <label className="check-row">
          <input type="checkbox" checked={authMethods.pin} onChange={(e) => setAuthMethods({ ...authMethods, pin: e.target.checked })} />
          PIN (default)
        </label>
        <label className="check-row">
          <input type="checkbox" checked={authMethods.google} onChange={(e) => setAuthMethods({ ...authMethods, google: e.target.checked })} />
          Google
        </label>
        <label className="check-row">
          <input type="checkbox" checked={authMethods.apple} onChange={(e) => setAuthMethods({ ...authMethods, apple: e.target.checked })} />
          Apple
        </label>
        <label className="check-row">
          <input type="checkbox" checked={authMethods.facebook} onChange={(e) => setAuthMethods({ ...authMethods, facebook: e.target.checked })} />
          Facebook
        </label>
        <label className="check-row">
          <input type="checkbox" checked={authMethods.emailOtp} onChange={(e) => setAuthMethods({ ...authMethods, emailOtp: e.target.checked })} />
          Email one-time code
        </label>
        <p className="field-hint">
          Current state: <b>{(Object.keys(authMethods) as (keyof typeof authMethods)[]).filter((k) => authMethods[k]).join(', ') || 'none'}</b>.
          Any sign-in added here needs a fresh prebuild / EAS build before it works on a
          phone — the native setup ships in the build, not in a sync. Switch each Circle
          product on or off on the <Link to="/circle-products">Circle Products page</Link>.
        </p>
        <button className="btn mint block" onClick={saveAuth} disabled={authBusy}>
          <KeyRound />{authBusy ? 'Saving…' : 'Save sign-in methods'}
        </button>
      </div>

      <div className="card">
        <SectionTitle icon={<KeyRound />}>Sign-in credentials — recorded here, not only in build files</SectionTitle>
        <p className="muted">
          The values each sign-in method needs, in one place. Public identifiers are stored
          in admin settings; the two secrets are stored encrypted (the API Keys store) and
          are never shown back — a saved secret shows only as “Saved”, and leaving its field
          blank keeps it. <b>Be precise about what these fields do:</b> they RECORD the values
          so the admin and Circle Console stay in sync. They do NOT replace the build-time
          setup — the phone still needs the native files / env vars and a fresh build, and the
          same values must also be pasted in Circle Console. The wallet reads the public
          identifiers for display only; the native SDK takes no client IDs at runtime.
        </p>
        <label>Google Web client ID</label>
        <input
          value={credGoogle}
          onChange={(e) => setCredGoogle(e.target.value)}
          placeholder="123456789012-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.apps.googleusercontent.com"
          autoComplete="off"
        />
        <p className="field-hint">
          {credentials?.present.googleWebClientId ? 'Saved. ' : 'Not saved yet. '}
          From Firebase → Project settings → Your apps → Web app. Also paste it in Circle Console →
          Wallets → User-Controlled → Configurator → Authentication Methods → Google. The phone
          still needs google-services.json (Android) and GoogleService-Info.plist (iOS) in
          prebuild-sync-src plus a fresh EAS build — this field alone does not make Google sign-in work.
        </p>
        <label>Facebook App ID</label>
        <input
          value={credFacebookAppId}
          onChange={(e) => setCredFacebookAppId(e.target.value)}
          placeholder="1234567890123456"
          autoComplete="off"
        />
        <p className="field-hint">
          {credentials?.present.facebookAppId ? 'Saved. ' : 'Not saved yet. '}
          From Meta for Developers → your app → Settings → Basic. Also paste it in Circle Console →
          Authentication Methods → Facebook. The phone still needs FACEBOOK_APP_ID as a build env
          var plus a fresh EAS build.
        </p>
        <label>Facebook Client Token (secret — never shown back)</label>
        <input
          type="password"
          value={credFacebookClientToken}
          onChange={(e) => setCredFacebookClientToken(e.target.value)}
          placeholder={credentials?.present.facebookClientToken ? 'Saved — leave blank to keep it' : 'Paste the Client Token'}
          autoComplete="off"
        />
        <label className="check-row">
          <input type="checkbox" checked={clearFacebookClientToken} onChange={(e) => setClearFacebookClientToken(e.target.checked)} />
          Remove the saved Client Token
        </label>
        <p className="field-hint">
          {credentials?.present.facebookClientToken ? 'Saved. ' : 'Not saved yet. '}
          From Meta for Developers → your app → Settings → Basic → Client Token. Also needed as the
          FACEBOOK_CLIENT_TOKEN build env var — the phone still needs a fresh EAS build with it set.
        </p>
        <label>Apple Services ID</label>
        <input
          value={credApple}
          onChange={(e) => setCredApple(e.target.value)}
          placeholder="com.stelix.signin"
          autoComplete="off"
        />
        <p className="field-hint">
          {credentials?.present.appleServicesId ? 'Saved. ' : 'Not saved yet. '}
          From developer.apple.com → Certificates, Identifiers &amp; Profiles → Identifiers → Services IDs.
          Paste it in Circle Console → Authentication Methods → Apple. No native file needs it — the
          app already carries the Sign in with Apple entitlement — but Console must have it.
        </p>
        <label>Email OTP — SMTP host</label>
        <input
          value={credSmtpHost}
          onChange={(e) => setCredSmtpHost(e.target.value)}
          placeholder="smtp.gmail.com"
          autoComplete="off"
        />
        <label>Email OTP — SMTP port</label>
        <input
          value={credSmtpPort}
          onChange={(e) => setCredSmtpPort(e.target.value)}
          placeholder="587"
          autoComplete="off"
        />
        <label>Email OTP — SMTP username</label>
        <input
          value={credSmtpUsername}
          onChange={(e) => setCredSmtpUsername(e.target.value)}
          placeholder="you@example.com"
          autoComplete="off"
        />
        <label>Email OTP — SMTP password (secret — never shown back)</label>
        <input
          type="password"
          value={credSmtpPassword}
          onChange={(e) => setCredSmtpPassword(e.target.value)}
          placeholder={credentials?.present.smtpPassword ? 'Saved — leave blank to keep it' : 'Paste the SMTP password'}
          autoComplete="off"
        />
        <label className="check-row">
          <input type="checkbox" checked={clearSmtpPassword} onChange={(e) => setClearSmtpPassword(e.target.checked)} />
          Remove the saved SMTP password
        </label>
        <p className="field-hint">
          {credentials?.present.smtpHost ? 'SMTP host saved. ' : 'SMTP not saved yet. '}
          The one-time code email is sent by CIRCLE, from the SMTP provider configured in Circle Console →
          Authentication Methods → Email OTP. The app never sends email — these fields record what was
          configured in Console, so the setup is in one place.
        </p>
        <button className="btn mint block" onClick={saveCredentials} disabled={credBusy}>
          <KeyRound />{credBusy ? 'Saving…' : 'Save sign-in credentials'}
        </button>
      </div>

      <div className="card">
        <SectionTitle icon={<ShieldCheck />}>How it works — and what is not built yet</SectionTitle>
        <p className="muted">
          SCA first: new Circle wallets are created as Smart Contract Accounts on Arc Testnet (chain 5042002) or Arc Mainnet (5042), USDC is the gas token. An SCA address is known before its first transaction and the contract deploys lazily on that first transaction. Older EOA wallets, if any exist, keep working alongside SCA wallets — EOA wallets cannot be converted. Flow: the backend creates a challenge (POST /api/circle/challenges) → the mobile app runs sdk.execute(challengeId) → the user approves with their PIN → Circle&apos;s MPC signs on the device. The backend never sees a key share.
        </p>
        <p className="muted">
          Expo Go is NOT supported for the Circle React Native SDK; it needs a dev build or EAS build.
        </p>
        <p className="muted">
          A Circle wallet cannot auto-sell. Auto-sell on a price target is done by the StelixVault contract plus the keeper — never by the wallet. Until a vault is deployed and registered in Chain Manager, every lock attempt is refused honestly by the backend.
        </p>
      </div>

      <div className="card">
        <SectionTitle icon={<Coins />}>Gas Station — Console setup (no code)</SectionTitle>
        <p className="muted">
          Gas sponsorship is a Circle Console policy, not code: once a wallet is SCA it is sponsored automatically when a policy exists and is active. Nothing in this backend or the app sends a sponsorship flag. Do this in Console:
        </p>
        <ol className="muted" style={{ paddingLeft: 20, margin: '8px 0' }}>
          <li>Console → toggle to mainnet (top-left) → Gas Station → Sponsorship Policy.</li>
          <li>Create a policy for Arc Mainnet (one network per policy) and set it as the Default Policy — it sponsors any transaction, including wallet creation and contract calls. Daily / per-transaction spend and operations limits are optional; blank means no limit. Daily limits reset 00:00 UTC.</li>
          <li>Create / Update, then Activate.</li>
          <li>Keep a valid credit card on file in the Console billing / settings screen.</li>
        </ol>
        <p className="muted">
          Fee: {CIRCLE_GAS_STATION.feePercent}% of the gas fee, billed in fiat. Invoiced on the 1st of each month or when sponsorship reaches ${CIRCLE_GAS_STATION.invoiceThresholdUsd}, whichever first; {CIRCLE_GAS_STATION.paymentWindowDays} days to pay — unpaid after that, or ${CIRCLE_GAS_STATION.pauseAfterExtraChargesUsd} further charges, pauses ALL Gas Station policies. Testnet: Circle auto-creates a default policy (Arc Testnet ${CIRCLE_GAS_STATION.testnetDailyLimitUsd}/day, sponsored token {CIRCLE_GAS_STATION.testnetSponsoredToken}, no billing).
        </p>
        <p className="muted">
          Honest limit: on Arc gas is USDC at ~$0.01 per transaction, and a user holding USDC already holds gas — sponsorship saves ~$0.01 per transaction and only truly matters for a user holding a non-USDC token with zero USDC. Circle Paymaster is not used: Arc is not on its supported-chain list.
        </p>
      </div>

      <div className="notice alert">
        <Wrench />
        <span>Setup checklist: 1) create a Circle account and App ID in the Console, 2) set CIRCLE_API_KEY as a Wrangler secret (command above — testnet and mainnet use separate keys), 3) save the App ID here, 4) press Test connection. Nothing here deploys a vault or moves funds.</span>
      </div>
    </div>
  )
}
