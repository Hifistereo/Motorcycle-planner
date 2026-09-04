import { describe, expect, it, vi } from 'vitest'
import { BRouterClient } from '../src/routing/brouter/client'
import { RoutingError } from '../src/routing/provider'
import { PRESETS } from '../src/criteria/presets'
import { brouterResponse, switchbackLine } from './fixtures/brouter'

const waypoints = [
  { lon: 11.0, lat: 47.0 },
  { lon: 11.3, lat: 47.2 },
]
const criteria = PRESETS[2]!.criteria
const coords = switchbackLine([11, 47], 3, 300, 60)

function memoryStore() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  }
}

/** Records every request and answers uploads and routes appropriately. */
function stubFetch(routeBody: unknown = brouterResponse(coords, { trackLength: 5000, totalTime: 400 })) {
  const urls: string[] = []
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    urls.push(url)
    if (init?.method === 'POST') {
      return new Response(JSON.stringify({ profileid: 'custom_123' }), { status: 200 })
    }
    return new Response(JSON.stringify(routeBody), { status: 200 })
  })
  return { impl: impl as unknown as typeof fetch, urls }
}

describe('BRouterClient', () => {
  it('uploads motorcycle.brf once, then routes against the returned id', async () => {
    // The profile is not one of BRouter's stock profiles, so it has to be
    // uploaded; doing it per request would be wasteful and slow.
    const { impl, urls } = stubFetch()
    const client = new BRouterClient({ fetchImpl: impl, store: memoryStore(), minRequestGapMs: 0 })

    await client.route({ waypoints, criteria })
    await client.route({ waypoints: [...waypoints, { lon: 11.5, lat: 47.4 }], criteria })

    expect(urls.filter((u) => u.endsWith('/profile'))).toHaveLength(1)
    expect(urls[1]).toContain('profile=custom_123')
  })

  it('sends criteria as profile: overrides rather than re-uploading', async () => {
    const { impl, urls } = stubFetch()
    const client = new BRouterClient({ fetchImpl: impl, store: memoryStore(), minRequestGapMs: 0 })

    await client.route({ waypoints, criteria })
    await client.route({ waypoints, criteria: { ...criteria, curviness: 10 } })

    expect(urls.filter((u) => u.endsWith('/profile'))).toHaveLength(1)
    expect(urls[1]).toContain('profile%3Acurviness=70')
    expect(urls[2]).toContain('profile%3Acurviness=10')
    expect(urls[2]).toContain('profile%3Aavoid_motorways=1')
  })

  it('passes heading and alternativeidx through', async () => {
    const { impl, urls } = stubFetch()
    const client = new BRouterClient({ fetchImpl: impl, store: memoryStore(), minRequestGapMs: 0 })
    await client.route({ waypoints, criteria, heading: 137.6, alternativeIdx: 2 })
    expect(urls[1]).toContain('heading=138')
    expect(urls[1]).toContain('alternativeidx=2')
  })

  it('caches identical requests', async () => {
    const { impl, urls } = stubFetch()
    const client = new BRouterClient({ fetchImpl: impl, store: memoryStore(), minRequestGapMs: 0 })
    await client.route({ waypoints, criteria })
    await client.route({ waypoints, criteria })
    expect(urls.filter((u) => !u.endsWith('/profile'))).toHaveLength(1)
  })

  it('treats a plain-text 200 as a routing failure, not as JSON', async () => {
    // BRouter reports "operation killed by thread-priority-watchdog" and
    // similar as text with a 200 status.
    const impl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'POST'
        ? new Response(JSON.stringify({ profileid: 'custom_1' }), { status: 200 })
        : new Response('operation killed by thread-priority-watchdog', { status: 200 }),
    ) as unknown as typeof fetch

    const client = new BRouterClient({ fetchImpl: impl, store: memoryStore(), minRequestGapMs: 0 })
    await expect(client.route({ waypoints, criteria })).rejects.toMatchObject({
      kind: 'no-route',
    })
  })

  it('surfaces a profile that fails to parse on the server', async () => {
    const impl = vi.fn(
      async () => new Response(JSON.stringify({ profileid: 'custom_1', error: 'Profile error: boom' }), { status: 200 }),
    ) as unknown as typeof fetch
    const client = new BRouterClient({ fetchImpl: impl, store: memoryStore(), minRequestGapMs: 0 })
    await expect(client.route({ waypoints, criteria })).rejects.toBeInstanceOf(RoutingError)
  })

  it('rejects a request with fewer than two waypoints', async () => {
    const { impl } = stubFetch()
    const client = new BRouterClient({ fetchImpl: impl, store: memoryStore(), minRequestGapMs: 0 })
    await expect(
      client.route({ waypoints: [{ lon: 11, lat: 47 }], criteria }),
    ).rejects.toMatchObject({ kind: 'no-route' })
  })

  it('detects a server that silently ignores profile: overrides', async () => {
    // The dangerous failure: parameters are dropped, every preset returns the
    // same route, and nothing looks broken. The probe varies maxSpeed, whose
    // effect on total-time does not depend on the local road network.
    const identical = brouterResponse(coords, { trackLength: 5000, totalTime: 400 })
    const { impl } = stubFetch(identical)
    const client = new BRouterClient({ fetchImpl: impl, store: memoryStore(), minRequestGapMs: 0 })

    await client.route({ waypoints, criteria })
    expect(await client.verifyProfileParams({ waypoints, criteria })).toBe(false)
  })

  it('confirms a server that honours them', async () => {
    let call = 0
    const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ profileid: 'custom_1' }), { status: 200 })
      }
      // 'maxSpeed=250' contains 'maxSpeed=25', so match the whole value.
      const slow = /maxSpeed=25(?:&|$)/.test(String(input))
      call++
      return new Response(
        JSON.stringify(brouterResponse(coords, { trackLength: 5000, totalTime: slow ? 720 : 90 })),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    const client = new BRouterClient({ fetchImpl: impl, store: memoryStore(), minRequestGapMs: 0 })
    expect(await client.verifyProfileParams({ waypoints, criteria })).toBe(true)
    expect(call).toBeGreaterThan(0)
  })

  it('falls back to baked profile uploads when overrides are unsupported', async () => {
    const { impl, urls } = stubFetch()
    const client = new BRouterClient({ fetchImpl: impl, store: fallbackStore(), minRequestGapMs: 0 })

    await client.route({ waypoints, criteria })
    await client.route({ waypoints, criteria: { ...criteria, curviness: 5 } })

    const uploads = urls.filter((u) => u.endsWith('/profile'))
    // One upload for the base profile, then one per distinct criteria set.
    expect(uploads.length).toBeGreaterThanOrEqual(3)
    expect(urls.some((u) => u.includes('profile%3Acurviness'))).toBe(false)
  })
})

/** A store that reports the profile-parameter probe as already failed. */
function fallbackStore() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => (k.startsWith('mp:params:') ? '0' : (map.get(k) ?? null)),
    setItem: (k: string, v: string) => void map.set(k, v),
  }
}
