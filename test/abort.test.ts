import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CRITERIA } from '../src/criteria/presets'
import { requestSignal } from '../src/routing/abort'
import { BRouterClient } from '../src/routing/brouter/client'

const natives = { any: AbortSignal.any, timeout: AbortSignal.timeout }
beforeEach(() => {
  vi.useFakeTimers()
  // An older phone: neither helper exists.
  Object.assign(AbortSignal, { any: undefined, timeout: undefined })
})
afterEach(() => {
  Object.assign(AbortSignal, natives)
  vi.useRealTimers()
})

it('passes on a cancellation without calling it a timeout', () => {
  const parent = new AbortController()
  const request = requestSignal(parent.signal, 1000)
  parent.abort()
  expect(request.signal.aborted).toBe(true)
  vi.advanceTimersByTime(5000)
  expect(request.timedOut()).toBe(false)
})

it('reports running out of time as a timeout', () => {
  const request = requestSignal(new AbortController().signal, 1000)
  vi.advanceTimersByTime(999)
  expect(request.signal.aborted).toBe(false)
  vi.advanceTimersByTime(1)
  expect(request.signal.aborted).toBe(true)
  expect(request.timedOut()).toBe(true)
  expect((request.signal.reason as Error).name).toBe('TimeoutError')
})

it('is aborted from the start when the caller already cancelled', () => {
  const parent = new AbortController()
  parent.abort()
  const request = requestSignal(parent.signal, 1000)
  expect(request.signal.aborted).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('works without a caller signal and cleans up when done', () => {
  const request = requestSignal(undefined, 1000)
  request.dispose()
  vi.advanceTimersByTime(5000)
  expect(request.signal.aborted).toBe(false)
  expect(request.timedOut()).toBe(false)
})

it('ignores a late cancellation once disposed', () => {
  const parent = new AbortController()
  const request = requestSignal(parent.signal, 1000)
  request.dispose()
  parent.abort()
  expect(request.signal.aborted).toBe(false)
})

describe('BRouterClient on a browser without AbortSignal.any or timeout', () => {
  const waypoints = [{ lon: 24.1, lat: 56.9 }, { lon: 24.3, lat: 56.8 }]
  const body = { features: [{ geometry: { coordinates: [[24.1, 56.9], [24.3, 56.8]] }, properties: {} }] }
  /** Uploads work; routing hangs until aborted, then fails as old browsers do. */
  const hanging = (_: unknown, init?: RequestInit) => init?.method === 'POST'
    ? Promise.resolve(new Response(JSON.stringify({ profileid: 'custom_1' })))
    : new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener('abort', () =>
        reject(new DOMException('Aborted', 'AbortError'))))

  it('can still route', async () => {
    const fetchImpl = async (_: unknown, init?: RequestInit) =>
      new Response(JSON.stringify(init?.method === 'POST' ? { profileid: 'custom_1' } : body))
    const client = new BRouterClient({ fetchImpl: fetchImpl as typeof fetch, minRequestGapMs: 0 })
    const route = client.route({ waypoints, criteria: DEFAULT_CRITERIA, signal: new AbortController().signal })
    await vi.advanceTimersByTimeAsync(10)
    expect((await route).coordinates).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives up on a profile upload whose answer never finishes', async () => {
    const stalling = async (_: unknown, init?: RequestInit) => new Response(new ReadableStream({
      start(body) { init!.signal!.addEventListener('abort', () => body.error(new DOMException('Aborted', 'AbortError'))) },
    }))
    const client = new BRouterClient({ fetchImpl: stalling as typeof fetch, minRequestGapMs: 0 })
    let failure: unknown
    client.route({ waypoints, criteria: DEFAULT_CRITERIA }).catch((err: unknown) => { failure = err })
    await vi.advanceTimersByTimeAsync(30_100)
    expect(failure).toMatchObject({ kind: 'profile' })
  })

  it('tells a timeout from a cancellation', async () => {
    const client = new BRouterClient({ fetchImpl: hanging as typeof fetch, minRequestGapMs: 0 })
    const slow = client.route({ waypoints, criteria: DEFAULT_CRITERIA, signal: new AbortController().signal })
    const slowResult = expect(slow).rejects.toMatchObject({ kind: 'server', message: expect.stringContaining('timed out') as string })
    await vi.advanceTimersByTimeAsync(30_100)
    await slowResult

    const controller = new AbortController()
    const cancelled = client.route({ waypoints, criteria: DEFAULT_CRITERIA, signal: controller.signal })
    const cancelledResult = expect(cancelled).rejects.toMatchObject({ kind: 'aborted' })
    await vi.advanceTimersByTimeAsync(10)
    controller.abort()
    await cancelledResult
  })
})
