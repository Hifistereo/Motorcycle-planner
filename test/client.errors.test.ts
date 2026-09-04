import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BRouterClient } from '../src/routing/brouter/client'
import { RoutingError } from '../src/routing/provider'
import { PRESETS } from '../src/criteria/presets'
import { brouterResponse, switchbackLine } from './fixtures/brouter'

/**
 * The happy path is covered in client.test.ts against a stub that always
 * answers 200. This file is the other half: what the client does when the
 * server is busy, broken, rude or absent. Fake timers keep the exponential
 * backoff from costing three and a half real seconds per case.
 */

const waypoints = [
  { lon: 11.0, lat: 47.0 },
  { lon: 11.3, lat: 47.2 },
]
const criteria = PRESETS[2]!.criteria
const okBody = brouterResponse(switchbackLine([11, 47], 3, 300, 60), {
  trackLength: 5000,
  totalTime: 400,
})

function memoryStore() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  }
}

/**
 * Answers profile uploads with a fixed id and routes from `responses`, taken in
 * order (the last one repeats once the list runs out).
 */
function stub(responses: Array<() => Response | Promise<Response>>) {
  const gets: string[] = []
  const posts: string[] = []
  let i = 0
  const impl = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'POST') {
      posts.push(url)
      return Promise.resolve(new Response(JSON.stringify({ profileid: 'custom_1' }), { status: 200 }))
    }
    gets.push(url)
    const next = responses[Math.min(i, responses.length - 1)]!
    i++
    return Promise.resolve(next())
  })
  return { impl: impl as unknown as typeof fetch, gets, posts }
}

const ok = () => new Response(JSON.stringify(okBody), { status: 200 })
const status = (code: number, body = 'nope') => () => new Response(body, { status: code })

function client(impl: typeof fetch, opts: { gapMs?: number } = {}) {
  return new BRouterClient({
    baseUrl: 'https://example.test/brouter',
    fetchImpl: impl,
    store: memoryStore(),
    minRequestGapMs: opts.gapMs ?? 0,
  })
}

/** Drive a promise to settlement while fake timers own every delay. */
async function resolve<T>(p: Promise<T>): Promise<T> {
  const settled = p.then(
    (v) => ({ ok: true as const, v }),
    (e: unknown) => ({ ok: false as const, e }),
  )
  await vi.runAllTimersAsync()
  const r = await settled
  if (r.ok) return r.v
  throw r.e
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('retrying', () => {
  it('retries a 429 and succeeds', async () => {
    const { impl, gets } = stub([status(429), status(429), ok])
    const route = await resolve(client(impl).route({ waypoints, criteria }))

    expect(route.distance).toBe(5000)
    expect(gets).toHaveLength(3)
  })

  it('retries a 503 and gives up as a server error', async () => {
    const { impl, gets } = stub([status(503)])
    const err = await resolve(
      client(impl)
        .route({ waypoints, criteria })
        .catch((e: unknown) => e),
    )

    expect(err).toBeInstanceOf(RoutingError)
    expect((err as RoutingError).kind).toBe('server')
    expect((err as RoutingError).message).toContain('busy')
    expect(gets).toHaveLength(3)
  })

  /**
   * Regression: a 4xx threw a RoutingError of kind 'server', which the catch
   * did not rethrow — so a permanent client error was retried three times,
   * costing a shared public server three requests and the rider 3.5 seconds.
   */
  it('does not retry a 404', async () => {
    const { impl, gets } = stub([status(404, 'no such profile')])
    const err = await resolve(
      client(impl)
        .route({ waypoints, criteria })
        .catch((e: unknown) => e),
    )

    expect((err as RoutingError).kind).toBe('server')
    expect(gets).toHaveLength(1)
  })

  it('does not retry a 400', async () => {
    const { impl, gets } = stub([status(400, 'bad lonlats')])
    await resolve(
      client(impl)
        .route({ waypoints, criteria })
        .catch((e: unknown) => e),
    )
    expect(gets).toHaveLength(1)
  })

  it('reports an unreachable server as a network error', async () => {
    const { impl, gets } = stub([
      () => {
        throw new TypeError('fetch failed')
      },
    ])
    const err = await resolve(
      client(impl)
        .route({ waypoints, criteria })
        .catch((e: unknown) => e),
    )

    expect((err as RoutingError).kind).toBe('network')
    expect(gets).toHaveLength(3)
  })
})

describe('bad payloads', () => {
  /**
   * BRouter answers routing failures as plain text with a 200 status, so the
   * body has to be sniffed rather than trusted.
   */
  it('treats a plain-text 200 as no route', async () => {
    const { impl } = stub([() => new Response('operation killed by thread-priority-watchdog')])
    const err = await resolve(
      client(impl)
        .route({ waypoints, criteria })
        .catch((e: unknown) => e),
    )

    expect((err as RoutingError).kind).toBe('no-route')
    expect((err as RoutingError).message).toContain('watchdog')
  })

  /**
   * Regression: an unparseable body surfaced as "Could not reach the routing
   * server" — a network message for a server that answered perfectly well.
   */
  it('names a malformed JSON body for what it is', async () => {
    const { impl, gets } = stub([() => new Response('{"features": [', { status: 200 })])
    const err = await resolve(
      client(impl)
        .route({ waypoints, criteria })
        .catch((e: unknown) => e),
    )

    expect((err as RoutingError).message).toContain('malformed')
    expect((err as RoutingError).kind).not.toBe('network')
    expect(gets).toHaveLength(1)
  })
})

describe('cancellation', () => {
  it('makes no request at all for an already-aborted signal', async () => {
    const { impl, gets } = stub([ok])
    const controller = new AbortController()
    controller.abort()

    const err = await resolve(
      client(impl)
        .route({ waypoints, criteria, signal: controller.signal })
        .catch((e: unknown) => e),
    )

    expect((err as RoutingError).kind).toBe('aborted')
    expect(gets).toHaveLength(0)
  })

  it('reports an abort mid-flight as cancelled, not as a failure', async () => {
    const { impl } = stub([
      () => {
        const e = new Error('aborted')
        e.name = 'AbortError'
        throw e
      },
    ])
    const err = await resolve(
      client(impl)
        .route({ waypoints, criteria })
        .catch((e: unknown) => e),
    )

    expect((err as RoutingError).kind).toBe('aborted')
  })
})

describe('profile upload', () => {
  it('reports an upload rejection as a profile error', async () => {
    const impl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
      Promise.resolve(
        init?.method === 'POST' ? new Response('boom', { status: 500 }) : new Response('{}'),
      ),
    ) as unknown as typeof fetch

    const err = await resolve(
      client(impl)
        .route({ waypoints, criteria })
        .catch((e: unknown) => e),
    )

    expect((err as RoutingError).kind).toBe('profile')
    expect((err as RoutingError).message).toContain('500')
  })

  it('reports an upload that returns no id', async () => {
    const impl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
      Promise.resolve(
        init?.method === 'POST'
          ? new Response(JSON.stringify({}), { status: 200 })
          : new Response('{}'),
      ),
    ) as unknown as typeof fetch

    const err = await resolve(
      client(impl)
        .route({ waypoints, criteria })
        .catch((e: unknown) => e),
    )

    expect((err as RoutingError).kind).toBe('profile')
    expect((err as RoutingError).message).toContain('no id')
  })

  /**
   * Regression: `capabilities()` memoised the promise including its rejection,
   * so a server that was down at page load stayed "down" for the lifetime of
   * the client even after it came back.
   */
  it('retries capability resolution after the server recovers', async () => {
    let uploadFails = true
    const impl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return Promise.resolve(
          uploadFails
            ? new Response('down', { status: 500 })
            : new Response(JSON.stringify({ profileid: 'custom_1' }), { status: 200 }),
        )
      }
      return Promise.resolve(new Response(JSON.stringify(okBody), { status: 200 }))
    }) as unknown as typeof fetch

    const c = client(impl)
    await resolve(c.route({ waypoints, criteria }).catch((e: unknown) => e))

    uploadFails = false
    const route = await resolve(c.route({ waypoints, criteria }))
    expect(route.distance).toBe(5000)
  })
})

describe('politeness', () => {
  /**
   * Every other client test sets the gap to zero, so the queue that keeps this
   * app from firing eight parallel requests at a free public server was never
   * actually exercised.
   */
  it('serialises requests and leaves the configured gap between them', async () => {
    const at: number[] = []
    const impl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return Promise.resolve(
          new Response(JSON.stringify({ profileid: 'custom_1' }), { status: 200 }),
        )
      }
      at.push(Date.now())
      return Promise.resolve(new Response(JSON.stringify(okBody), { status: 200 }))
    }) as unknown as typeof fetch

    const c = client(impl, { gapMs: 250 })
    // Four distinct routes, so none of them is served from the cache.
    await resolve(
      Promise.all(
        [0.1, 0.2, 0.3, 0.4].map((d) =>
          c.route({ waypoints: [waypoints[0]!, { lon: 11 + d, lat: 47.2 }], criteria }),
        ),
      ),
    )

    expect(at).toHaveLength(4)
    for (let i = 1; i < at.length; i++) {
      expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(250)
    }
  })
})

describe('caching', () => {
  it('serves a repeated route from cache without another request', async () => {
    const { impl, gets } = stub([ok])
    const c = client(impl)
    await resolve(c.route({ waypoints, criteria }))
    await resolve(c.route({ waypoints, criteria }))
    expect(gets).toHaveLength(1)
  })

  /**
   * Dragging a marker produces a new URL per position, so the cache has to be
   * bounded or it grows for the life of the page.
   */
  it('evicts the oldest entries rather than growing without limit', async () => {
    const { impl, gets } = stub([ok])
    const c = client(impl)

    // Comfortably past the 50-entry cap.
    for (let i = 0; i < 60; i++) {
      await resolve(c.route({ waypoints: [waypoints[0]!, { lon: 11 + i / 1000, lat: 47.2 }], criteria }))
    }
    const afterFill = gets.length

    // The very first route is long gone and must be fetched again.
    await resolve(c.route({ waypoints: [waypoints[0]!, { lon: 11, lat: 47.2 }], criteria }))
    expect(gets.length).toBe(afterFill + 1)

    // The most recent one is still there.
    await resolve(
      c.route({ waypoints: [waypoints[0]!, { lon: 11 + 59 / 1000, lat: 47.2 }], criteria }),
    )
    expect(gets.length).toBe(afterFill + 1)
  })
})
