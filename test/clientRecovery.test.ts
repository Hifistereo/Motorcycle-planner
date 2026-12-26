import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_CRITERIA } from '../src/criteria/presets'
import { BRouterClient } from '../src/routing/brouter/client'
import { brouterResponse, switchbackLine } from './fixtures/brouter'

const request = { waypoints: [{ lon: 24, lat: 57 }, { lon: 25, lat: 57 }], criteria: DEFAULT_CRITERIA }
const route = () => new Response(JSON.stringify(brouterResponse(switchbackLine([24, 57], 3, 300, 60), { trackLength: 5000, totalTime: 400 })))
/** `answer` decides each GET from the profile id it carries. */
function server(answer: (profile: string) => Response) {
  let uploads = 0
  const gets: string[] = []
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return new Response(JSON.stringify({ profileid: `custom_${++uploads}` }))
    const profile = new URL(url).searchParams.get('profile')!
    gets.push(profile)
    return answer(profile)
  }) as unknown as typeof fetch
  return { fetchImpl, gets, uploads: () => uploads }
}
const remembering = (value: string) => ({ getItem: (k: string) => (k.startsWith('mp:profile:') ? value : null), setItem: vi.fn() })

describe('recovering from server trouble', () => {
  it('uploads the profile again when the server no longer has it', async () => {
    // The public server answers an unknown profile with an empty HTTP 500.
    const s = server((profile) => (profile === 'custom_old' ? new Response('', { status: 500 }) : route()))
    let stored = 'custom_old'
    const store = { getItem: (k: string) => (k.startsWith('mp:profile:') ? stored : null), setItem: (k: string, v: string) => { if (k.startsWith('mp:profile:')) stored = v } }
    const client = new BRouterClient({ fetchImpl: s.fetchImpl, store, minRequestGapMs: 0 })
    await expect(client.route(request)).resolves.toHaveProperty('distance', 5000)
    expect(s.gets).toEqual(['custom_old', 'custom_1'])
    expect(stored).toBe('custom_1')
  })
  it('does not keep re-uploading when the server is simply broken', async () => {
    vi.useFakeTimers()
    try {
      const s = server(() => new Response('', { status: 500 }))
      const client = new BRouterClient({ fetchImpl: s.fetchImpl, store: remembering('custom_old'), minRequestGapMs: 0 })
      const failed = expect(client.route(request)).rejects.toMatchObject({ kind: 'server' })
      await vi.runAllTimersAsync(); await failed
      expect(s.uploads()).toBe(1)
    } finally { vi.useRealTimers() }
  })
  it('routes even when browser storage throws', async () => {
    const blocked = () => { throw new DOMException('blocked', 'SecurityError') }
    const client = new BRouterClient({ fetchImpl: server(route).fetchImpl, store: { getItem: blocked, setItem: blocked }, minRequestGapMs: 0 })
    await expect(client.route(request)).resolves.toHaveProperty('distance', 5000)
  })
  it('explains errors without showing HTML', async () => {
    const message = async (body: string, status: number) => new BRouterClient({ minRequestGapMs: 0, fetchImpl: server(() => new Response(body, { status })).fetchImpl })
      .route(request).then(() => '', (e: Error) => e.message)
    expect(await message('<html></html>', 404)).toBe('The routing server returned an error (HTTP 404)')
    expect(await message('{"type": "Feat', 200)).toMatch(/incomplete response/)
  })
  it('retries a refused request, then says the server is limiting traffic', async () => {
    vi.useFakeTimers()
    try {
      let refusals = 1
      const s = server(() => (refusals-- > 0 ? new Response('<html>', { status: 403 }) : route()))
      const client = new BRouterClient({ fetchImpl: s.fetchImpl, minRequestGapMs: 0 })
      const recovered = client.route(request)
      await vi.runAllTimersAsync()
      expect((await recovered).distance).toBe(5000)
      refusals = Infinity
      const failed = expect(client.route({ ...request, heading: 1 })).rejects.toThrow(/limiting traffic/)
      await vi.runAllTimersAsync(); await failed
      expect(s.gets).toHaveLength(5)
    } finally { vi.useRealTimers() }
  })
  it('names the connection when the profile cannot be uploaded', async () => {
    const client = new BRouterClient({ minRequestGapMs: 0, fetchImpl: async () => { throw new TypeError('fetch failed') } })
    await expect(client.route(request)).rejects.toMatchObject({ kind: 'profile', message: expect.stringMatching(/connection/) })
  })
})
