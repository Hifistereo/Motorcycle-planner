// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRESETS } from '../src/criteria/presets'
import { clearDeviceData, readStored, writeStored } from '../src/state/deviceStorage'
import { clearDraft, loadDraft, saveDraft } from '../src/state/draft'
import type { Plan } from '../src/state/plan'
import { DEFAULT_VIEWPORT, loadCriteria, loadViewport, saveCriteria, saveViewport } from '../src/state/preferences'

const plan: Plan = {
  waypoints: [
    { id: 'a', lon: 24.1052, lat: 56.9496, name: 'Rīga' },
    { id: 'b', lon: 24.349, lat: 56.82, name: 'Ķegums' },
  ],
  criteria: { ...PRESETS[2]!.criteria, maxTrackGrade: 3 },
  roundTripOptions: { allowOutAndBack: true, maxOutAndBackM: 12_500 },
  targetDistanceM: 150_000,
  direction: 'NE',
  heading: 74.9,
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})
afterEach(() => vi.unstubAllGlobals())

const refusingStorage = () => ({
  length: 0,
  key: () => null,
  getItem: () => null,
  removeItem: () => undefined,
  setItem: () => {
    throw new DOMException('full', 'QuotaExceededError')
  },
})

describe('draft', () => {
  it('brings back the whole plan, heading and Latvian names included', () => {
    expect(saveDraft(plan)).toBe(true)
    const { waypoints, ...rest } = loadDraft()!
    const { waypoints: original, ...expected } = plan
    expect(rest).toEqual(expected)
    expect(waypoints.map(({ lon, lat, name }) => ({ lon, lat, name }))).toEqual(
      original.map(({ lon, lat, name }) => ({ lon, lat, name })),
    )
  })

  it('has nothing to restore once cleared or emptied', () => {
    saveDraft(plan)
    clearDraft()
    expect(loadDraft()).toBeUndefined()
    saveDraft(plan)
    saveDraft({ ...plan, waypoints: [] })
    expect(loadDraft()).toBeUndefined()
  })

  it.each([
    ['a coordinate off the globe', { ...plan, waypoints: [{ id: 'a', lon: 24, lat: 956 }] }],
    ['a missing coordinate', { ...plan, waypoints: [{ id: 'a', lon: 24 }] }],
    ['an unknown direction', { ...plan, direction: 'up' }],
    ['damaged criteria', { ...plan, criteria: { curviness: 'very' } }],
    ['no target distance', { ...plan, targetDistanceM: null }],
    ['a list', []],
  ])('ignores a stored draft with %s', (_, stored) => {
    writeStored('draft:v1', stored)
    expect(loadDraft()).toBeUndefined()
  })

  it('ignores stored text that is not JSON', () => {
    localStorage.setItem('motorcycle-planner:draft:v1', '{oops')
    expect(loadDraft()).toBeUndefined()
  })
})

describe('preferences', () => {
  it('opens on Latvia first, then where the map was left', () => {
    expect(loadViewport()).toEqual(DEFAULT_VIEWPORT)
    saveViewport({ lon: 25.27, lat: 57.31, zoom: 11.2 })
    expect(loadViewport()).toEqual({ lon: 25.27, lat: 57.31, zoom: 11.2 })
    writeStored('map-view:v1', { lon: 25, lat: 57, zoom: null })
    expect(loadViewport()).toEqual(DEFAULT_VIEWPORT)
  })

  it.each(PRESETS.map((p) => [p.name, p.criteria] as const))('remembers the %s criteria exactly', (_, criteria) => {
    saveCriteria(criteria)
    expect(loadCriteria()).toEqual(criteria)
  })

  it('rejects criteria outside their range', () => {
    writeStored('criteria:v1', { ...plan.criteria, difficulty: 9 })
    expect(loadCriteria()).toBeUndefined()
    writeStored('criteria:v1', { ...plan.criteria, curviness: 400 })
    expect(loadCriteria()).toBeUndefined()
  })
})

describe('when the browser refuses storage', () => {
  it('reports a full quota instead of throwing', () => {
    vi.stubGlobal('localStorage', refusingStorage())
    expect(saveDraft(plan)).toBe(false)
    expect(saveViewport(DEFAULT_VIEWPORT)).toBe(false)
  })

  it('survives storage that throws on access', () => {
    const blocked = { configurable: true, get: () => { throw new DOMException('blocked', 'SecurityError') } }
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', blocked)
    try {
      expect(readStored('draft:v1')).toBeUndefined()
      expect(saveDraft(plan)).toBe(false)
      expect(loadDraft()).toBeUndefined()
      expect(loadViewport()).toEqual(DEFAULT_VIEWPORT)
      expect(() => clearDraft()).not.toThrow()
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original)
      else delete (globalThis as { localStorage?: Storage }).localStorage
    }
  })
})

it('clears everything of ours and nothing of anyone else', () => {
  saveDraft(plan)
  saveCriteria(plan.criteria)
  localStorage.setItem('motorcycle-planner:routes:v1', '[]')
  localStorage.setItem('another-app', 'keep')
  sessionStorage.setItem('mp:profile:abc', 'custom_1')
  sessionStorage.setItem('another-app', 'keep')

  expect(clearDeviceData()).toBe(true)

  expect(Object.keys(localStorage)).toEqual(['another-app'])
  expect(Object.keys(sessionStorage)).toEqual(['another-app'])
})
