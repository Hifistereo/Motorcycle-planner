// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ClearDataPanel } from '../src/ui/ClearDataPanel'
import { GenerationProgress } from '../src/ui/GenerationProgress'
import { MapActions } from '../src/ui/MapActions'
import { DraftKeptNotice, InsertStopNotice } from '../src/ui/MapNotice'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})

const show = (element: ReactElement) => act(() => root.render(element))
const button = (label: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement
const tap = (label: string) => act(async () => button(label).click())

type Success = (position: { coords: { longitude: number; latitude: number; accuracy: number } }) => void
type Failure = (error: { code: number }) => void

it('asks for the location only when tapped', async () => {
  const getCurrentPosition = vi.fn((ok: Success) =>
    ok({ coords: { longitude: 24.1, latitude: 56.9, accuracy: 12 } }))
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } })
  const onLocated = vi.fn()
  show(createElement(MapActions, { canFitRoute: false, onFitRoute: vi.fn(), canClear: false, onClear: vi.fn(), onLocated }))
  expect(getCurrentPosition).not.toHaveBeenCalled()

  await tap('My location')
  expect(onLocated).toHaveBeenCalledWith(24.1, 56.9)
  expect(button('Fit route').disabled).toBe(true)
})

it.each([[1, 'access is off'], [2, 'not available'], [3, 'too long']])(
  'explains location error %i and stays usable', async (code, text) => {
    vi.stubGlobal('navigator', {
      geolocation: { getCurrentPosition: (_: Success, fail: Failure) => fail({ code }) },
    })
    const onLocated = vi.fn()
    show(createElement(MapActions, { canFitRoute: true, onFitRoute: vi.fn(), canClear: false, onClear: vi.fn(), onLocated }))
    await tap('My location')
    expect(host.textContent).toContain(text)
    expect(onLocated).not.toHaveBeenCalled()
    expect(button('My location').disabled).toBe(false)
    expect(button('Fit route').disabled).toBe(false)
  })

it('names both neighbours when inserting a stop, and can be cancelled', async () => {
  const onCancel = vi.fn()
  show(createElement(InsertStopNotice, { before: 'Rīga', after: 'Finish', onCancel }))
  expect(host.textContent).toContain('between Rīga and Finish')
  await tap('Cancel')
  expect(onCancel).toHaveBeenCalledTimes(1)
})

it('discards the draft only when told to', async () => {
  const onOpen = vi.fn()
  const onDiscard = vi.fn()
  show(createElement(DraftKeptNotice, { onOpen, onDiscard }))
  await tap('Open my draft')
  expect(onDiscard).not.toHaveBeenCalled()
  await tap('Discard draft')
  expect(onDiscard).toHaveBeenCalledTimes(1)
})

it('deletes stored data only after a second, explicit tap', async () => {
  localStorage.setItem('motorcycle-planner:routes:v1', '[]')
  const onCleared = vi.fn()
  show(createElement(ClearDataPanel, { savedRouteCount: 2, onCleared }))
  await tap('Clear stored data')
  expect(host.textContent).toContain('2 saved routes')
  await tap('Keep')
  expect(localStorage.length).toBe(1)
  await tap('Clear stored data')
  await tap('Delete everything')
  expect(localStorage.length).toBe(0)
  expect(onCleared).toHaveBeenCalledTimes(1)
})

it('shows that a slow search is alive, and never calls requests routes', () => {
  vi.useFakeTimers()
  try {
    const generation = { running: true, startedAt: Date.now(), done: 2, total: 8, candidates: [] }
    show(createElement(GenerationProgress, { generation }))
    expect(host.textContent).toContain('Still searching for more · 0 s')
    act(() => { vi.advanceTimersByTime(12_000) })
    expect(host.textContent).toContain('Still searching for more · 12 s')
    show(createElement(GenerationProgress, { generation: { ...generation, phase: 'repairing', done: 8 } }))
    expect(host.textContent).toContain('Repairing out-and-back sections')
    expect(host.textContent).toContain('8 of at most 8 server requests used, including retries and adjustments')
    expect(host.textContent).toContain('You can use a result now')
    expect(host.textContent).not.toMatch(/%|route \d of/)
  } finally { vi.useRealTimers() }
})
