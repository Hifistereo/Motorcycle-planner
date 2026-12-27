// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ClearDataPanel } from '../src/ui/ClearDataPanel'
import { GenerationProgress } from '../src/ui/GenerationProgress'
import { MapActions } from '../src/ui/MapActions'
import { DraftKeptNotice, InsertStopNotice } from '../src/ui/MapNotice'
import { MapStatus } from '../src/ui/MapStatus'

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
  show(createElement(MapActions, { canFitRoute: false, onFitRoute: vi.fn(), onLocated }))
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
    show(createElement(MapActions, { canFitRoute: true, onFitRoute: vi.fn(), onLocated }))
    await tap('My location')
    expect(host.textContent).toContain(text)
    expect(onLocated).not.toHaveBeenCalled()
    expect(button('My location').disabled).toBe(false)
    expect(button('Fit route').disabled).toBe(false)
  })

it('shows distance, then progress, then an error with a retry', async () => {
  const onRetry = vi.fn()
  const props = { distanceM: 42_000, routing: false, error: undefined, onOpenPanel: vi.fn(), onRetry }
  show(createElement(MapStatus, props))
  expect(host.textContent).toContain('42 km')
  show(createElement(MapStatus, { ...props, routing: true }))
  expect(host.textContent).toContain('Calculating')
  show(createElement(MapStatus, { ...props, error: 'BRouter is busy' }))
  expect(host.textContent).toContain('BRouter is busy')
  expect(host.textContent).not.toContain('42 km')
  await tap('Retry')
  expect(onRetry).toHaveBeenCalledTimes(1)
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

it('shows that a slow search is alive', () => {
  vi.useFakeTimers()
  try {
    show(createElement(GenerationProgress, { phase: undefined, requestsUsed: 0, hasResults: false }))
    expect(host.textContent).toContain('route 1 of up to 8 · 0 s')
    act(() => { vi.advanceTimersByTime(12_000) })
    expect(host.textContent).toContain('route 1 of up to 8 · 12 s')
    show(createElement(GenerationProgress, { phase: 'repairing', requestsUsed: 8, hasResults: true }))
    expect(host.textContent).toContain('route 8 of up to 8')
    expect(host.textContent).toContain('You can use a result now')
  } finally { vi.useRealTimers() }
})
