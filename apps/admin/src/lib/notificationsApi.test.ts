// Notifications API functions (admin/src/lib/api.ts): request shapes
// for the worker-2 push endpoints, plus the enabled-toggle endpoint
// added with the Notifications page. Stubs fetch and asserts the exact
// path, method and JSON body each call sends.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'

describe('notifications API request shapes', () => {
  const realFetch = globalThis.fetch
  let calls: { url: string; method: string; body: unknown }[] = []

  beforeEach(() => {
    calls = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) as unknown : undefined,
      })
      return new Response(
        JSON.stringify({
          ok: true, id: 1, status: 'sent', sentCount: 2, failedCount: 0,
          totalDevices: 2, disabledTokens: 0, notifications: [], devices: [], enabled: 0,
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('sendNotification POSTs title/body/targetType/targetValue to /api/admin/notifications/send', async () => {
    const r = await api.sendNotification({
      title: 'Hi', body: 'Hello', targetType: 'wallet', targetValue: '0xCca907AE079DB7638A4d2D3e82defaea5FBDF383',
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('/api/admin/notifications/send')
    expect(calls[0].method).toBe('POST')
    expect(calls[0].body).toEqual({
      title: 'Hi', body: 'Hello', targetType: 'wallet',
      targetValue: '0xCca907AE079DB7638A4d2D3e82defaea5FBDF383',
    })
    expect(r.status).toBe('sent')
    expect(r.sentCount).toBe(2)
  })

  it('sendNotification with targetType all omits targetValue', async () => {
    await api.sendNotification({ title: 'Hi', body: 'Hello', targetType: 'all' })
    expect(calls[0].body).toEqual({ title: 'Hi', body: 'Hello', targetType: 'all' })
  })

  it('getNotifications GETs /api/admin/notifications', async () => {
    await api.getNotifications()
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('/api/admin/notifications')
    expect(calls[0].method).toBe('GET')
  })

  it('getPushDevices GETs /api/admin/push/devices', async () => {
    await api.getPushDevices()
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('/api/admin/push/devices')
    expect(calls[0].method).toBe('GET')
  })

  it('setPushDeviceEnabled POSTs { enabled: 0|1 } to /api/admin/push/devices/:id/enabled', async () => {
    await api.setPushDeviceEnabled(7, false)
    expect(calls[0].url).toBe('/api/admin/push/devices/7/enabled')
    expect(calls[0].method).toBe('POST')
    expect(calls[0].body).toEqual({ enabled: 0 })
    await api.setPushDeviceEnabled(7, true)
    expect(calls[1].body).toEqual({ enabled: 1 })
  })
})
