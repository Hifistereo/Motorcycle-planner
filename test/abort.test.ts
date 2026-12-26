import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { requestSignal } from '../src/routing/abort'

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
