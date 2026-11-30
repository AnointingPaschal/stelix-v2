// Stelix Admin — sign-in credentials for the Circle sign-in
// methods (Admin → Circle → Sign-in credentials, Task 3).
//
// STORAGE RULES (do not invent a new secrets scheme):
// - Public identifiers live in admin_settings (migration 0016, no
//   new migration): Google Web client ID, Facebook App ID, Apple
//   Services ID, SMTP host / port / username.
// - Secrets live in the api_keys table, AES-GCM encrypted with a key
//   derived from CONFIG_SIGNING_SECRET (src/lib/apiKeys.ts — the same
//   store as the Circle API key): Facebook Client Token
//   (name `facebook-client-token`) and SMTP password (name
//   `smtp-password`). A secret value is NEVER returned by a GET, never
//   put in /api/sync, and never logged — the admin UI shows only
//   "saved" / "not saved".
//
// BUILD-TIME vs RUNTIME — what these fields can and cannot do
// (the admin page repeats this next to each field, and the mobile
// app reads the values for display / diagnostics only):
// - Google Web client ID: the native Google sign-in reads it from the
//   BUNDLED google-services.json (Android) / GoogleService-Info.plist
//   (iOS). The field records the value so the admin and Console stay
//   in sync; it does NOT replace the Firebase files, and the same
//   value must also be pasted in Circle Console (Social Logins →
//   Google). A fresh EAS build is still needed once the files exist.
// - Facebook App ID / Client Token: baked into Android strings.xml
//   at prebuild (FACEBOOK_APP_ID / FACEBOOK_CLIENT_TOKEN env) and the
//   iOS AppDelegate FBSDK wiring. The fields record the values; a
//   fresh EAS build with those env vars is still required.
// - Apple Services ID: used ONLY in Circle Console (Social Logins →
//   Apple). No native file needs it; the field records it.
// - SMTP host / port / username / password: the OTP email is sent by
//   CIRCLE, from the SMTP provider configured in Circle Console
//   (Social Logins → Email OTP). The app never sends email. The fields
//   record what was configured in Console.
export interface CircleSignInCredentialsAdmin {
  googleWebClientId: string | null
  facebookAppId: string | null
  appleServicesId: string | null
  smtpHost: string | null
  smtpPort: number | null
  smtpUsername: string | null
  /** Presence only — never a secret value. */
  present: {
    googleWebClientId: boolean
    facebookAppId: boolean
    facebookClientToken: boolean
    appleServicesId: boolean
    smtpHost: boolean
    smtpPassword: boolean
  }
}

/** admin_settings keys for the public identifiers. */
export const CIRCLE_CREDENTIAL_SETTING_KEYS = {
  googleWebClientId: 'circle_cred_google_web_client_id',
  facebookAppId: 'circle_cred_facebook_app_id',
  appleServicesId: 'circle_cred_apple_services_id',
  smtpHost: 'circle_cred_smtp_host',
  smtpPort: 'circle_cred_smtp_port',
  smtpUsername: 'circle_cred_smtp_username',
} as const

/** api_keys names for the two secrets (AES-GCM, see lib/apiKeys.ts). */
export const CIRCLE_CRED_FACEBOOK_CLIENT_TOKEN_KEY = 'facebook-client-token'
export const CIRCLE_CRED_SMTP_PASSWORD_KEY = 'smtp-password'

const GOOGLE_WEB_CLIENT_ID_RE = /^\d+-[A-Za-z0-9_-]{16,}\.apps\.googleusercontent\.com$/
const FACEBOOK_APP_ID_RE = /^\d{8,20}$/
const APPLE_SERVICES_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*(\.[A-Za-z0-9][A-Za-z0-9_-]*)+$/
const SMTP_HOST_RE = /^(localhost|[A-Za-z0-9][A-Za-z0-9-]*(\.[A-Za-z0-9][A-Za-z0-9-]*)+)$/

export function isValidGoogleWebClientId(v: string): boolean {
  return GOOGLE_WEB_CLIENT_ID_RE.test(v.trim())
}

export function isValidFacebookAppId(v: string): boolean {
  return FACEBOOK_APP_ID_RE.test(v.trim())
}

export function isValidAppleServicesId(v: string): boolean {
  return APPLE_SERVICES_ID_RE.test(v.trim())
}

export function isValidSmtpHost(v: string): boolean {
  return SMTP_HOST_RE.test(v.trim())
}

/** Normalise the raw admin_settings values (strings, or absent) plus
 *  the secrets' presence into the typed credentials the admin page
 *  and GET /api/circle/config serve. A stored value that no longer
 *  validates falls back to null (not served) — a bad stored value
 *  never reaches the app as if it were valid. */
export function parseCircleSignInCredentialsAdmin(raw: {
  googleWebClientId?: string | null
  facebookAppId?: string | null
  appleServicesId?: string | null
  smtpHost?: string | null
  smtpPort?: string | null
  smtpUsername?: string | null
  facebookClientTokenPresent?: boolean
  smtpPasswordPresent?: boolean
}): CircleSignInCredentialsAdmin {
  const str = (v: string | null | undefined): string | null => {
    const t = (v ?? '').trim()
    return t !== '' ? t : null
  }
  const googleWebClientId = str(raw.googleWebClientId)
  const facebookAppId = str(raw.facebookAppId)
  const appleServicesId = str(raw.appleServicesId)
  const smtpHost = str(raw.smtpHost)
  const smtpUsername = str(raw.smtpUsername)
  const portRaw = str(raw.smtpPort)
  const port = portRaw !== null && /^\d+$/.test(portRaw) ? Number(portRaw) : null
  return {
    googleWebClientId: googleWebClientId !== null && isValidGoogleWebClientId(googleWebClientId) ? googleWebClientId : null,
    facebookAppId: facebookAppId !== null && isValidFacebookAppId(facebookAppId) ? facebookAppId : null,
    appleServicesId: appleServicesId !== null && isValidAppleServicesId(appleServicesId) ? appleServicesId : null,
    smtpHost: smtpHost !== null && isValidSmtpHost(smtpHost) ? smtpHost : null,
    smtpPort: port !== null && port >= 1 && port <= 65535 ? port : null,
    smtpUsername,
    present: {
      googleWebClientId: googleWebClientId !== null,
      facebookAppId: facebookAppId !== null,
      facebookClientToken: raw.facebookClientTokenPresent === true,
      appleServicesId: appleServicesId !== null,
      smtpHost: smtpHost !== null,
      smtpPassword: raw.smtpPasswordPresent === true,
    },
  }
}

/** A partial credentials update, as the Worker writes it. Public
 *  fields: a string saves it, null / '' clears it, absent leaves it
 *  untouched. Secrets: a non-empty string saves a new value, absent
 *  leaves it untouched, `clear*` deletes the stored secret. */
export interface CircleCredentialsUpdate {
  googleWebClientId?: string | null
  facebookAppId?: string | null
  appleServicesId?: string | null
  smtpHost?: string | null
  smtpPort?: number | null
  smtpUsername?: string | null
  facebookClientToken?: string
  clearFacebookClientToken?: boolean
  smtpPassword?: string
  clearSmtpPassword?: boolean
}

/**
 * Validate a partial credentials update (only the keys present are
 * checked; absent keys are left untouched by the caller). Returns
 * the normalised values to store, or null + errors. A public field
 * that fails its format check is rejected, never stored half-valid.
 */
export function validateCircleCredentialsInput(input: unknown): {
  settings: CircleCredentialsUpdate | null
  errors: string[]
} {
  const errors: string[] = []
  if (typeof input !== 'object' || input === null) {
    return { settings: null, errors: ['settings must be an object'] }
  }
  const p = input as Record<string, unknown>
  const out: CircleCredentialsUpdate = {}

  const stringField = (
    key: keyof CircleCredentialsUpdate,
    validate: (v: string) => boolean,
    message: string,
  ) => {
    if (!(key in p)) return
    const raw = p[key]
    if (raw === null || raw === undefined || raw === '') {
      ;(out as Record<string, unknown>)[key] = null
      return
    }
    if (typeof raw !== 'string') {
      errors.push(`${String(key)} must be text.`)
      return
    }
    const v = raw.trim()
    if (v.length > 500) {
      errors.push(`${String(key)} is too long (max 500 characters).`)
      return
    }
    if (!validate(v)) errors.push(message)
    else (out as Record<string, unknown>)[key] = v
  }

  stringField(
    'googleWebClientId',
    isValidGoogleWebClientId,
    'Google Web client ID must look like 123456789012-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.apps.googleusercontent.com (from Firebase → Project settings → Your apps → Web app).',
  )
  stringField(
    'facebookAppId',
    isValidFacebookAppId,
    'Facebook App ID must be the numeric App ID from Meta for Developers → your app → Settings → Basic.',
  )
  stringField(
    'appleServicesId',
    isValidAppleServicesId,
    'Apple Services ID must be a reverse-domain identifier, e.g. com.stelix.signin (from developer.apple.com → Certificates, Identifiers & Profiles → Identifiers → Services IDs).',
  )
  stringField(
    'smtpHost',
    isValidSmtpHost,
    'SMTP host must be a hostname, e.g. smtp.gmail.com.',
  )

  if ('smtpPort' in p) {
    const raw = p.smtpPort
    if (raw === null || raw === undefined || raw === '') out.smtpPort = null
    else if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 65535) out.smtpPort = raw
    else if (typeof raw === 'string' && /^\d+$/.test(raw.trim()) && Number(raw.trim()) >= 1 && Number(raw.trim()) <= 65535) out.smtpPort = Number(raw.trim())
    else errors.push('SMTP port must be a number from 1 to 65535 (587 is the usual one).')
  }

  if ('smtpUsername' in p) {
    const raw = p.smtpUsername
    if (raw === null || raw === undefined || raw === '') out.smtpUsername = null
    else if (typeof raw === 'string' && raw.trim() !== '' && raw.trim().length <= 200) out.smtpUsername = raw.trim()
    else errors.push('SMTP username must be text (max 200 characters).')
  }

  const secretField = (key: 'facebookClientToken' | 'smtpPassword', clearKey: 'clearFacebookClientToken' | 'clearSmtpPassword') => {
    if (key in p) {
      const raw = p[key]
      if (typeof raw !== 'string' || raw === '') {
        errors.push(`${key} must be text — leave the field out to keep the saved value, or use ${clearKey} to remove it.`)
      } else if (raw.length > 2000) {
        errors.push(`${key} is too long (max 2000 characters).`)
      } else (out as Record<string, unknown>)[key] = raw
    }
    if (clearKey in p) {
      const raw = p[clearKey]
      if (typeof raw !== 'boolean') errors.push(`${clearKey} must be true or false.`)
      else (out as Record<string, unknown>)[clearKey] = raw
    }
  }
  secretField('facebookClientToken', 'clearFacebookClientToken')
  secretField('smtpPassword', 'clearSmtpPassword')

  if (errors.length > 0) return { settings: null, errors }
  return { settings: out, errors }
}
