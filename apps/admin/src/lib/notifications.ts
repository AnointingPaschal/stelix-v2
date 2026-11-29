// Push notification compose helpers (Notifications page).
//
// Pure, UI-testable logic: draft validation (mirrors the Worker's
// 100/500 maxima and target rules), target labels, and the "how many
// devices will this reach" count computed from the fetched device list.
// No fetch here — the API calls live in src/lib/api.ts.
//
// NOTE on the device list: GET /api/admin/push/devices returns the
// wallet address SHORTENED (first 6 + last 4 characters), never the
// full address, so a wallet target can only be matched against the
// shortened form — countTargetDevices shortens the target the same way
// before comparing. A full push token is never in the list at all
// (truncated to first 8 + last 4), so it can never be displayed.

export const PUSH_TITLE_MAX = 100
export const PUSH_BODY_MAX = 500

export type NotificationTargetType = 'all' | 'wallet' | 'chain'

/** Built-in compose templates (Notifications page). Tapping one fills
 *  the Title + Message fields — the target picker and the Review &
 *  send confirm are unchanged, and the text stays editable before
 *  sending. Short and plain, in the admin's own voice. Every title is
 *  within the 100-character max and every body within the 500 max. */
export interface NotificationTemplate {
  id: string
  label: string
  title: string
  body: string
}

export const NOTIFICATION_TEMPLATES: NotificationTemplate[] = [
  {
    id: 'new-update',
    label: 'New update available',
    title: 'A new Stelix update is here',
    body: 'Update Stelix to the latest version for the newest fixes and improvements.',
  },
  {
    id: 'lock-target',
    label: 'Your lock hit its target',
    title: 'Your lock hit its target',
    body: 'Your locked token reached its price target. Open Stelix to see what happened next.',
  },
  {
    id: 'lock-matured',
    label: 'Your lock matured',
    title: 'Your lock matured',
    body: 'Your lock has reached its end date. Your tokens are ready — open Stelix to unlock them.',
  },
  {
    id: 'price-alert',
    label: 'Price alert',
    title: 'Price alert',
    body: 'One of your tokens moved sharply. Open Stelix to check the price.',
  },
  {
    id: 'welcome',
    label: 'Welcome to Stelix',
    title: 'Welcome to Stelix',
    body: 'Welcome to Stelix — lock your tokens, set a target, and let Stelix watch the market for you.',
  },
  {
    id: 'maintenance',
    label: 'Maintenance notice',
    title: 'Stelix is down for maintenance',
    body: 'Stelix is briefly down for maintenance. We will be back shortly — your locks are safe.',
  },
  {
    id: 'token-sale',
    label: 'Token sale is live',
    title: 'A new token sale is live',
    body: 'A new token sale is live on Stelix. Open the app to take a look before it ends.',
  },
  {
    id: 'test',
    label: 'Test notification',
    title: 'Test notification',
    body: 'This is a test notification from Stelix. If you can read this, push notifications are working.',
  },
]

/** The fields countTargetDevices needs from a device row. */
export interface PushDeviceLike {
  id: number
  wallet_address: string | null
  enabled: number
}

/** Shortened wallet address, exactly as the Worker shortens it for the
 *  devices list: first 6 + last 4 characters. Lowercased, because the
 *  Worker stores wallet addresses lowercase — so a shortened target
 *  matches the shortened address the devices list carries. */
export function shortenWalletAddress(address: string): string {
  const a = address.trim().toLowerCase()
  return a.length <= 12 ? a : `${a.slice(0, 6)}…${a.slice(-4)}`
}

/** Shown under the target picker whenever "chain" is selected. Chain
 *  targeting is currently a broadcast: device rows carry no chain, so
 *  a chain target reaches every enabled device. The page must say so
 *  plainly instead of presenting it as per-chain targeting. */
export const CHAIN_TARGET_CAVEAT =
  'Chain targeting currently reaches all enabled devices — devices are not registered per chain yet, so this goes to everyone with notifications on.'

const WALLET_RE = /^0x[0-9a-fA-F]{40}$/

/** Client-side draft check, mirroring the server's validation so a bad
 *  draft is caught before the confirm modal. Returns an error message,
 *  or null when the draft is sendable. */
export function validateNotificationDraft(
  title: string,
  body: string,
  targetType: NotificationTargetType,
  targetValue?: string,
): string | null {
  const t = title.trim()
  const b = body.trim()
  if (!t) return 'Add a title first.'
  if (t.length > PUSH_TITLE_MAX) return `Title must be ${PUSH_TITLE_MAX} characters or fewer.`
  if (!b) return 'Add a message first.'
  if (b.length > PUSH_BODY_MAX) return `Message must be ${PUSH_BODY_MAX} characters or fewer.`
  if (targetType === 'wallet') {
    if (!targetValue || !WALLET_RE.test(targetValue.trim())) return 'Enter the full wallet address (0x…) to send to.'
  }
  if (targetType === 'chain') {
    if (!targetValue) return 'Pick a chain first.'
  }
  return null
}

/** How many enabled devices a send would reach, from the fetched device
 *  list. 'all' and 'chain' both count every enabled device (see the
 *  chain caveat above); 'wallet' counts only enabled devices whose
 *  shortened wallet matches the target. */
export function countTargetDevices(
  devices: PushDeviceLike[],
  targetType: NotificationTargetType,
  targetValue?: string,
): number {
  const enabled = devices.filter((d) => d.enabled === 1)
  if (targetType === 'wallet') {
    if (!targetValue) return 0
    const short = shortenWalletAddress(targetValue.trim()).toLowerCase()
    return enabled.filter((d) => (d.wallet_address ?? '').toLowerCase() === short).length
  }
  return enabled.length
}

/** Plain-language target label for the history list and the confirm modal. */
export function targetLabel(
  targetType: NotificationTargetType,
  targetValue?: string | null,
  chainName?: string | null,
): string {
  if (targetType === 'wallet') return `Wallet ${targetValue ? shortenWalletAddress(targetValue) : ''}`.trim()
  if (targetType === 'chain') return chainName ? `Chain: ${chainName}` : `Chain ${targetValue ?? ''}`.trim()
  return 'All devices'
}
