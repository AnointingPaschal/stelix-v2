// Push notification compose helpers (admin/src/lib/notifications.ts):
// draft validation against the 100/500 maxima, and the device-count
// computation per target (all / wallet / chain).
import { describe, expect, it } from 'vitest'
import {
  CHAIN_TARGET_CAVEAT,
  NOTIFICATION_TEMPLATES,
  PUSH_BODY_MAX,
  PUSH_TITLE_MAX,
  countTargetDevices,
  shortenWalletAddress,
  targetLabel,
  validateNotificationDraft,
  type PushDeviceLike,
} from './notifications'

const WALLET = '0xCca907AE079DB7638A4d2D3e82defaea5FBDF383'
const OTHER_WALLET = '0x1111111111111111111111111111111111111111'

const devices: PushDeviceLike[] = [
  { id: 1, wallet_address: '0xcca9…f383', enabled: 1 },
  { id: 2, wallet_address: '0xcca9…f383', enabled: 1 },
  { id: 3, wallet_address: '0x1111…1111', enabled: 1 },
  { id: 4, wallet_address: '0xcca9…f383', enabled: 0 },
  { id: 5, wallet_address: null, enabled: 1 },
]

describe('validateNotificationDraft', () => {
  it('accepts a draft at exactly the 100/500 maxima', () => {
    expect(validateNotificationDraft('x'.repeat(PUSH_TITLE_MAX), 'y'.repeat(PUSH_BODY_MAX), 'all')).toBeNull()
    expect(validateNotificationDraft('Hi', 'Hello', 'wallet', WALLET)).toBeNull()
    expect(validateNotificationDraft('Hi', 'Hello', 'chain', 'arc-mainnet')).toBeNull()
  })

  it('rejects empty title and body', () => {
    expect(validateNotificationDraft('   ', 'Hello', 'all')).toBe('Add a title first.')
    expect(validateNotificationDraft('Hi', '   ', 'all')).toBe('Add a message first.')
  })

  it('rejects a title of 101 and a body of 501 characters', () => {
    expect(validateNotificationDraft('x'.repeat(101), 'Hello', 'all')).toBe(
      'Title must be 100 characters or fewer.',
    )
    expect(validateNotificationDraft('Hi', 'y'.repeat(501), 'all')).toBe(
      'Message must be 500 characters or fewer.',
    )
  })

  it('requires a full 0x wallet address for a wallet target', () => {
    expect(validateNotificationDraft('Hi', 'Hello', 'wallet')).not.toBeNull()
    expect(validateNotificationDraft('Hi', 'Hello', 'wallet', '0x1234')).not.toBeNull()
    expect(validateNotificationDraft('Hi', 'Hello', 'wallet', 'not-an-address')).not.toBeNull()
  })

  it('requires a chain id for a chain target', () => {
    expect(validateNotificationDraft('Hi', 'Hello', 'chain')).not.toBeNull()
    expect(validateNotificationDraft('Hi', 'Hello', 'chain', '')).not.toBeNull()
  })
})

describe('countTargetDevices', () => {
  it("'all' counts every enabled device", () => {
    expect(countTargetDevices(devices, 'all')).toBe(4)
  })

  it("'wallet' counts only enabled devices for that wallet", () => {
    expect(countTargetDevices(devices, 'wallet', WALLET)).toBe(2)
    expect(countTargetDevices(devices, 'wallet', OTHER_WALLET)).toBe(1)
    expect(countTargetDevices(devices, 'wallet', '')).toBe(0)
  })

  it("'chain' counts every enabled device — chain targeting is a broadcast today", () => {
    expect(countTargetDevices(devices, 'chain', 'arc-mainnet')).toBe(4)
    expect(CHAIN_TARGET_CAVEAT).toContain('all enabled devices')
  })
})

describe('shortenWalletAddress / targetLabel', () => {
  it('shortens to first 6 + last 4, matching the Worker', () => {
    expect(shortenWalletAddress(WALLET)).toBe('0xcca9…f383')
  })

  it('labels each target in plain language', () => {
    expect(targetLabel('all')).toBe('All devices')
    expect(targetLabel('wallet', WALLET)).toBe('Wallet 0xcca9…f383')
    expect(targetLabel('chain', 'arc-mainnet', 'Arc Mainnet')).toBe('Chain: Arc Mainnet')
    expect(targetLabel('chain', 'arc-mainnet')).toBe('Chain arc-mainnet')
  })
})

describe('NOTIFICATION_TEMPLATES', () => {
  it('ships the eight built-in templates, in order', () => {
    expect(NOTIFICATION_TEMPLATES.map((t) => t.label)).toEqual([
      'New update available',
      'Your lock hit its target',
      'Your lock matured',
      'Price alert',
      'Welcome to Stelix',
      'Maintenance notice',
      'Token sale is live',
      'Test notification',
    ])
    expect(new Set(NOTIFICATION_TEMPLATES.map((t) => t.id)).size).toBe(NOTIFICATION_TEMPLATES.length)
  })

  it('every template fills a valid draft — title and body within the maxima', () => {
    for (const t of NOTIFICATION_TEMPLATES) {
      expect(t.title.length).toBeGreaterThan(0)
      expect(t.title.length).toBeLessThanOrEqual(PUSH_TITLE_MAX)
      expect(t.body.length).toBeGreaterThan(0)
      expect(t.body.length).toBeLessThanOrEqual(PUSH_BODY_MAX)
      // Tapping a template must produce a draft the compose form accepts.
      expect(validateNotificationDraft(t.title, t.body, 'all')).toBeNull()
    }
  })
})
