import { describe, expect, it } from 'vitest'
import {
  CIRCLE_CRED_FACEBOOK_CLIENT_TOKEN_KEY,
  CIRCLE_CRED_SMTP_PASSWORD_KEY,
  isValidAppleServicesId,
  isValidFacebookAppId,
  isValidGoogleWebClientId,
  isValidSmtpHost,
  parseCircleSignInCredentialsAdmin,
  validateCircleCredentialsInput,
} from '../circleCredentials'

describe('Circle sign-in credential validators (Task 3)', () => {
  it('Google Web client ID: <digits>-<16+ chars>.apps.googleusercontent.com', () => {
    expect(isValidGoogleWebClientId('123456789012-abcdefghijklmnopqrstuvwxyz123456.apps.googleusercontent.com')).toBe(true)
    expect(isValidGoogleWebClientId('123456789012-abc.apps.googleusercontent.com')).toBe(false) // too short
    expect(isValidGoogleWebClientId('123456789012-abcdefghijklmnopqrstuvwxyz123456.apps.example.com')).toBe(false)
    expect(isValidGoogleWebClientId('not-a-client-id')).toBe(false)
    expect(isValidGoogleWebClientId('')).toBe(false)
  })

  it('Facebook App ID: 8–20 digits', () => {
    expect(isValidFacebookAppId('1234567890123456')).toBe(true)
    expect(isValidFacebookAppId('12345678')).toBe(true)
    expect(isValidFacebookAppId('1234567')).toBe(false)
    expect(isValidFacebookAppId('abc123456789')).toBe(false)
    expect(isValidFacebookAppId('')).toBe(false)
  })

  it('Apple Services ID: reverse-domain with at least one dot', () => {
    expect(isValidAppleServicesId('com.stelix.signin')).toBe(true)
    expect(isValidAppleServicesId('com.stelix')).toBe(true)
    expect(isValidAppleServicesId('stelix')).toBe(false)
    expect(isValidAppleServicesId('com..signin')).toBe(false)
    expect(isValidAppleServicesId('.com.stelix')).toBe(false)
    expect(isValidAppleServicesId('')).toBe(false)
  })

  it('SMTP host: hostname or localhost, never a URL', () => {
    expect(isValidSmtpHost('smtp.gmail.com')).toBe(true)
    expect(isValidSmtpHost('localhost')).toBe(true)
    expect(isValidSmtpHost('mail.example.co.uk')).toBe(true)
    expect(isValidSmtpHost('https://smtp.gmail.com')).toBe(false)
    expect(isValidSmtpHost('not a host')).toBe(false)
    expect(isValidSmtpHost('')).toBe(false)
  })
})

describe('parseCircleSignInCredentialsAdmin', () => {
  it('keeps valid public identifiers and reports secret presence only', () => {
    const parsed = parseCircleSignInCredentialsAdmin({
      googleWebClientId: '123456789012-abcdefghijklmnopqrstuvwxyz123456.apps.googleusercontent.com',
      facebookAppId: '1234567890123456',
      appleServicesId: 'com.stelix.signin',
      smtpHost: 'smtp.gmail.com',
      smtpPort: '587',
      smtpUsername: 'you@example.com',
      facebookClientTokenPresent: true,
      smtpPasswordPresent: true,
    })
    expect(parsed.googleWebClientId).toContain('.apps.googleusercontent.com')
    expect(parsed.facebookAppId).toBe('1234567890123456')
    expect(parsed.smtpPort).toBe(587)
    expect(parsed.smtpUsername).toBe('you@example.com')
    expect(parsed.present.facebookClientToken).toBe(true)
    expect(parsed.present.smtpPassword).toBe(true)
    expect(parsed.present.googleWebClientId).toBe(true)
  })

  it('drops an invalid stored value from the served field (presence still says a value is stored)', () => {
    const parsed = parseCircleSignInCredentialsAdmin({
      googleWebClientId: 'garbage',
      facebookAppId: 'abc',
      smtpPort: 'not-a-port',
    })
    expect(parsed.googleWebClientId).toBeNull()
    expect(parsed.facebookAppId).toBeNull()
    expect(parsed.smtpPort).toBeNull()
    expect(parsed.present.googleWebClientId).toBe(true) // a value IS stored — it just does not validate
    expect(parsed.present.facebookClientToken).toBe(false)
    expect(parsed.present.smtpPassword).toBe(false)
  })

  it('tolerates an empty settings row — everything null / not present', () => {
    expect(parseCircleSignInCredentialsAdmin({})).toEqual({
      googleWebClientId: null,
      facebookAppId: null,
      appleServicesId: null,
      smtpHost: null,
      smtpPort: null,
      smtpUsername: null,
      present: {
        googleWebClientId: false,
        facebookAppId: false,
        facebookClientToken: false,
        appleServicesId: false,
        smtpHost: false,
        smtpPassword: false,
      },
    })
  })
})

describe('validateCircleCredentialsInput', () => {
  it('accepts an empty update (nothing changes)', () => {
    const { settings, errors } = validateCircleCredentialsInput({})
    expect(errors).toEqual([])
    expect(settings).toEqual({})
  })

  it('accepts valid public fields and non-empty secrets', () => {
    const { settings, errors } = validateCircleCredentialsInput({
      googleWebClientId: '123456789012-abcdefghijklmnopqrstuvwxyz123456.apps.googleusercontent.com',
      facebookAppId: '1234567890123456',
      smtpPort: '587',
      facebookClientToken: 'EAABsecret',
      smtpPassword: 'hunter2',
    })
    expect(errors).toEqual([])
    expect(settings?.facebookClientToken).toBe('EAABsecret')
    expect(settings?.smtpPassword).toBe('hunter2')
    expect(settings?.smtpPort).toBe(587)
  })

  it('empty string clears a public field; a clear flag deletes a secret', () => {
    const { settings } = validateCircleCredentialsInput({
      googleWebClientId: '',
      clearFacebookClientToken: true,
      clearSmtpPassword: true,
    })
    expect(settings?.googleWebClientId).toBeNull()
    expect(settings?.clearFacebookClientToken).toBe(true)
    expect(settings?.clearSmtpPassword).toBe(true)
  })

  it('rejects an invalid value and reports which field', () => {
    const { settings, errors } = validateCircleCredentialsInput({ googleWebClientId: 'garbage' })
    expect(settings).toBeNull()
    expect(errors.some((e) => e.includes('Google Web client ID'))).toBe(true)
    const badPort = validateCircleCredentialsInput({ smtpPort: '70000' })
    expect(badPort.settings).toBeNull()
    expect(badPort.errors.some((e) => e.includes('SMTP port'))).toBe(true)
    const emptySecret = validateCircleCredentialsInput({ facebookClientToken: '' })
    expect(emptySecret.settings).toBeNull()
    expect(emptySecret.errors.some((e) => e.includes('facebookClientToken'))).toBe(true)
    expect(validateCircleCredentialsInput('nope').settings).toBeNull()
  })

  it('a secret and its clear flag together are both kept (the Worker applies the clear after the save)', () => {
    const { settings, errors } = validateCircleCredentialsInput({ smtpPassword: 'x', clearSmtpPassword: true })
    expect(errors).toEqual([])
    expect(settings?.smtpPassword).toBe('x')
    expect(settings?.clearSmtpPassword).toBe(true)
  })

  it('the secret store names are stable', () => {
    expect(CIRCLE_CRED_FACEBOOK_CLIENT_TOKEN_KEY).toBe('facebook-client-token')
    expect(CIRCLE_CRED_SMTP_PASSWORD_KEY).toBe('smtp-password')
  })
})
