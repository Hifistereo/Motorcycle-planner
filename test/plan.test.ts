// @vitest-environment happy-dom
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from 'lz-string'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRESETS } from '../src/criteria/presets'
import type { RouteRequest } from '../src/routing/provider'
import { loadDraft, saveDraft } from '../src/state/draft'
import type { Plan } from '../src/state/plan'
import { loadCriteria, saveCriteria } from '../src/state/preferences'
import { decodeState, encodeState } from '../src/state/urlCodec'
import type { RouteResult } from '../src/types'

/** Both made by the code before target, direction and heading were in links. */
const OLD_LINK = 'N4IgbiBcCMA0IHMqgIYBs0HsDuB5ArgC4CCAdgCYBCKAxgNZSEBO+ApvALYoAeBJF1egFko0AEwBWAAxSAvvGxQA2mIAs0KRLFTYEgGwBOVQb061AZgAcOgLTiTUgLrwayjTssTY0L+dg7oaGcQUmUQACVAakAEFBB4QDZAVgR8DgBnEEdZIA'
const OLDEST_LINK = 'N4IgbiBcCMA0IHcoG0BMAWaAGArKrsOAbAJzolEEYDMAHAQLTSoVYC68AxitgbTrGgDqsAtGgcQAOxQgASoGpAAOYBDEPEBsgAFMlAVwC2AZxBsAvkA'

const mocks = vi.hoisted(() => ({ route: vi.fn(), verifyProfileParams: vi.fn(async (_req: RouteRequest) => true), capabilities: vi.fn(async () => ({})) }))
vi.mock('../src/routing/brouter/client', () => ({ BRouterClient: class {
  route = mocks.route
  verifyProfileParams = mocks.verifyProfileParams
  capabilities = mocks.capabilities
} }))

const line: RouteResult = { coordinates: [[24.1, 56.9], [24.2, 56.9], [24.3, 56.8]], distance: 20000, segments: [] }
/** An accepted round trip: it ends where it starts and has a heading. */
const loop: Plan = {
  waypoints: [
    { id: 'a', lon: 24.1052, lat: 56.9496, name: 'Rīga' },
    { id: 'b', lon: 24.349, lat: 57.12, name: 'Ķegums' },
    { id: 'c', lon: 24.6, lat: 56.82, name: 'Via 2' },
    { id: 'd', lon: 24.1052, lat: 56.9496, name: 'Finish' },
  ],
  criteria: { ...PRESETS[4]!.criteria, maxTrackGrade: 2 },
  roundTripOptions: { allowOutAndBack: true, maxOutAndBackM: 7_500 },
  targetDistanceM: 150_000,
  direction: 'NE',
  heading: 75,
}
const mine: Plan = { ...loop, waypoints: [{ id: 'x', lon: 21, lat: 56.5, name: 'Liepāja' }, { id: 'y', lon: 21.5, lat: 57.4, name: 'Finish' }], heading: undefined, direction: 'S' }
const linkTo = ({ waypoints, criteria, roundTripOptions, ...extras }: Plan) =>
  `#r=${encodeState(waypoints, criteria, roundTripOptions, extras)}`
const places = (waypoints: Plan['waypoints']) => waypoints.map(({ lon, lat, name }) => ({ lon, lat, name }))

async function openAt(hash: string) {
  history.replaceState(null, '', `/Motorcycle-planner/${hash}`)
  const { usePlanner } = await import('../src/state/store')
  const result = usePlanner.getState().openPage()
  return { store: usePlanner, result }
}
const settle = () => vi.advanceTimersByTimeAsync(400)
const lastRequest = () => mocks.route.mock.lastCall![0] as RouteRequest

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  localStorage.clear()
  mocks.route.mockReset().mockResolvedValue(line)
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('links', () => {
  it('carry the whole plan of a chosen round trip', () => {
    const { waypoints, ...rest } = decodeState(linkTo(loop).slice(3))!
    const { waypoints: expected, ...plan } = loop
    expect(rest).toEqual(plan)
    expect(places(waypoints)).toEqual(places(expected))
  })

  it.each([
    [OLD_LINK, { allowOutAndBack: true, maxOutAndBackM: 12_500 }],
    [OLDEST_LINK, { allowOutAndBack: false, maxOutAndBackM: 10_000 }],
  ])('made by earlier versions still open', (link, options) => {
    const plan = decodeState(link)!
    expect(plan.waypoints.map((w) => w.name)).toEqual(['Rīga', 'Ķegums'])
    expect(plan.criteria).toEqual(PRESETS[3]!.criteria)
    expect(plan.roundTripOptions).toEqual(options)
    expect(plan).not.toHaveProperty('heading')
  })

  it('survive "+" being read as a space, and percent-encoding by a messenger', () => {
    // Vary the plan until the compressed text holds a "+", then read it back
    // the way the page does.
    const links = Array.from({ length: 40 }, (_, i) => linkTo({ ...loop, targetDistanceM: 100_000 + i * 1000 }))
    const withPlus = links.filter((l) => l.includes('+'))
    expect(withPlus.length).toBeGreaterThan(0)
    for (const link of withPlus) {
      const read = new URLSearchParams(link.slice(1)).get('r')!
      expect(read).toContain(' ')
      expect(decodeState(read)?.waypoints).toHaveLength(4)
      const encoded = new URLSearchParams(`r=${encodeURIComponent(link.slice(3))}`).get('r')!
      expect(decodeState(encoded)?.waypoints).toHaveLength(4)
    }
  })

  it.each([
    ['a heading off the compass', { h: 400 }],
    ['a heading that is text', { h: 'north' }],
    ['an unknown direction', { l: [150_000, 12] }],
    ['an impossible target', { l: [-5, 1] }],
    ['a target that is not a pair', { l: 7 }],
    ['criteria out of range', { c: [700, 65, 0, 2, 0, 11] }],
  ])('are refused with %s', (_, damage) => {
    const payload = JSON.parse(decompressFromEncodedURIComponent(linkTo(loop).slice(3))) as object
    expect(decodeState(compressToEncodedURIComponent(JSON.stringify({ ...payload, ...damage })))).toBeUndefined()
  })
})

describe('opening a shared link', () => {
  it('routes the plan once, with its heading, and generates nothing', async () => {
    const { store, result } = await openAt(linkTo(loop))
    expect(result).toBe('restored')
    await settle()
    expect(mocks.route).toHaveBeenCalledTimes(1)
    expect(lastRequest().heading).toBe(75)
    expect(lastRequest().criteria).toEqual(loop.criteria)
    expect(store.getState()).toMatchObject({ targetDistanceM: 150_000, direction: 'NE', route: line })
    expect(store.getState().generation.candidates).toEqual([])
    expect(places(store.getState().waypoints)).toEqual(places(loop.waypoints))
  })

  it('stores nothing until the visitor edits it', async () => {
    await openAt(linkTo(loop))
    await settle()
    expect(localStorage.length).toBe(0)
  })

  it('leaves an existing draft alone, however much the shared plan is edited', async () => {
    saveDraft(mine)
    const { store } = await openAt(linkTo(loop))
    expect(store.getState().draftKept).toBe(true)
    store.getState().addWaypoint(25, 57)
    store.getState().setCriteria({ curviness: 5 })
    store.getState().clearWaypoints()
    store.getState().addWaypoint(25, 57)
    expect(places(loadDraft()!.waypoints)).toEqual(places(mine.waypoints))

    store.getState().openDraft()
    expect(places(store.getState().waypoints)).toEqual(places(mine.waypoints))
    expect(store.getState().draftKept).toBe(false)
    expect(location.hash).toBe('')
    expect(location.pathname).toBe('/Motorcycle-planner/')
  })

  it('keeps saving the draft after Back to the shared plan and Forward again', async () => {
    saveDraft(mine)
    const { store } = await openAt(linkTo(loop))
    store.getState().openDraft()
    // Back and Forward change the address and fire hashchange, as App handles.
    history.replaceState(null, '', `/Motorcycle-planner/${linkTo(loop)}`)
    store.getState().openPage()
    expect(store.getState().draftKept).toBe(true)
    history.replaceState(null, '', '/Motorcycle-planner/')
    store.getState().openPage()
    expect(store.getState().draftKept).toBe(false)
    store.getState().addWaypoint(25, 57)
    expect(loadDraft()?.waypoints).toHaveLength(3)
  })

  it('starts keeping the shared plan once the draft is discarded', async () => {
    saveDraft(mine)
    const { store } = await openAt(linkTo(loop))
    store.getState().discardDraft()
    expect(loadDraft()).toBeUndefined()
    store.getState().addWaypoint(25, 57)
    expect(loadDraft()?.waypoints).toHaveLength(5)
  })

  it('does not mistake the rider\'s own link for somebody else\'s', async () => {
    saveDraft(loop)
    const { store } = await openAt(linkTo(loop))
    expect(store.getState().draftKept).toBe(false)
  })

  it('shows the edited plan after a reload, not the original link', async () => {
    const { store } = await openAt(linkTo(loop))
    store.getState().removeWaypoint(store.getState().waypoints[1]!.id)
    const { hash } = location
    expect(decodeState(hash.slice(3))!.waypoints).toHaveLength(3)
    // The heading belonged to the loop as it was.
    expect(decodeState(hash.slice(3))).not.toHaveProperty('heading')
  })

  it('keeps the points when routing fails, and Retry recovers', async () => {
    mocks.route.mockRejectedValueOnce(new Error('offline'))
    const { store } = await openAt(linkTo(loop))
    await settle()
    expect(store.getState().error).toBeTruthy()
    expect(store.getState().linkInvalid).toBe(false)
    expect(store.getState().waypoints).toHaveLength(4)
    store.getState().recalculate()
    await settle()
    expect(store.getState()).toMatchObject({ error: undefined, route: line })
    expect(lastRequest().heading).toBe(75)
  })

  it.each(['#r=broken', '#r=%%%', `#r=${encodeState(loop.waypoints.slice(0, 1), loop.criteria)}`])(
    'says so when the link is unusable (%s), and still offers the draft', async (hash) => {
      saveDraft(mine)
      const { store, result } = await openAt(hash)
      expect(result).toBe('invalid')
      expect(store.getState().linkInvalid).toBe(true)
      expect(location.hash).toBe('')
      expect(places(store.getState().waypoints)).toEqual(places(mine.waypoints))
    })

  it('replaces the plan when a second link is opened in the same tab', async () => {
    const { store } = await openAt(linkTo(loop))
    await settle()
    location.hash = linkTo(mine)
    expect(store.getState().openPage()).toBe('restored')
    await settle()
    expect(places(store.getState().waypoints)).toEqual(places(mine.waypoints))
    expect(lastRequest().heading).toBeUndefined()
  })
})

describe('drafts and preferences', () => {
  it('bring back an accepted round trip after a reload', async () => {
    saveDraft(loop)
    const { store, result } = await openAt('')
    expect(result).toBe('none')
    await settle()
    expect(lastRequest().heading).toBe(75)
    expect(store.getState()).toMatchObject({ targetDistanceM: 150_000, direction: 'NE' })
  })

  it('remember the route style without a plan, but never someone else\'s', async () => {
    saveCriteria(PRESETS[0]!.criteria)
    const { store } = await openAt('')
    expect(store.getState()).toMatchObject({ criteria: PRESETS[0]!.criteria, presetId: 'fast' })
    store.getState().applyPreset(PRESETS[1]!.id)
    expect(loadCriteria()).toEqual(PRESETS[1]!.criteria)
    location.hash = linkTo(loop)
    store.getState().openPage()
    expect(loadCriteria()).toEqual(PRESETS[1]!.criteria)
  })

  it('admit a full storage and carry on', async () => {
    const { store } = await openAt('')
    vi.stubGlobal('localStorage', { setItem() { throw new DOMException('full', 'QuotaExceededError') } })
    store.getState().setWaypoints(mine.waypoints)
    await settle()
    expect(store.getState()).toMatchObject({ storageFailed: true, route: line })
  })

  it('are gone after a reset, and are not written back', async () => {
    const { store } = await openAt(linkTo(loop))
    store.getState().addWaypoint(25, 57)
    localStorage.clear()
    store.getState().reset()
    await settle()
    expect(localStorage.length).toBe(0)
    expect(store.getState()).toMatchObject({ waypoints: [], savedRoutes: [], direction: 'any', routing: false })
    expect(location.hash).toBe('')
  })
})

describe('saved routes', () => {
  it('keep the round trip request and heading', async () => {
    const { store } = await openAt(linkTo(loop))
    await settle()
    store.getState().saveCurrent('Vidzeme')
    vi.resetModules()
    const fresh = (await openAt('')).store
    fresh.getState().loadSaved(fresh.getState().savedRoutes[0]!.id)
    await settle()
    expect(fresh.getState()).toMatchObject({ targetDistanceM: 150_000, direction: 'NE', routeHeading: 75, criteria: loop.criteria })
    expect(lastRequest().heading).toBe(75)
    // The draft kept alongside must be the same plan, heading included.
    expect(loadDraft()?.heading).toBe(75)
  })

  it('from before that still load', async () => {
    localStorage.setItem('motorcycle-planner:routes:v1', JSON.stringify([
      { id: 'old', name: 'Old', savedAt: 1, waypoints: mine.waypoints, criteria: mine.criteria }]))
    const { store } = await openAt('')
    store.getState().loadSaved('old')
    await settle()
    expect(store.getState()).toMatchObject({ targetDistanceM: 200_000, direction: 'any', route: line })
  })
})

it('inserts the next stop where "+" was pressed, once', async () => {
  const { store } = await openAt(linkTo(mine))
  store.getState().startInsert(1)
  store.getState().insertWaypoint(store.getState().insertAt!, 21.2, 57)
  expect(store.getState().waypoints.map((w) => w.name)).toEqual(['Liepāja', 'Via 1', 'Finish'])
  expect(store.getState().insertAt).toBeUndefined()
})

it('gives a reason not to share exactly when the route is not ready', async () => {
  const { shareBlocker } = await import('../src/state/planReadiness')
  const { isRouteReady } = await import('../src/state/routeReady')
  const { store } = await openAt('')
  const agree = (ready: boolean) => {
    expect(isRouteReady(store.getState())).toBe(ready)
    expect(shareBlocker(store.getState()) === undefined).toBe(ready)
  }
  agree(false)
  store.getState().setWaypoints(mine.waypoints)
  agree(false)
  await settle()
  agree(true)
  store.setState({ generation: { running: true, done: 0, total: 8, candidates: [] } })
  agree(false)
  store.setState({ generation: { running: false, done: 0, total: 0, candidates: [{} as never] } })
  agree(false)
  store.getState().dismissCandidates()
  agree(true)
  mocks.route.mockRejectedValueOnce(new Error('offline'))
  store.getState().setCriteria({ curviness: 1 })
  agree(false)
  await settle()
  agree(false)
})
