import { describe, expect, it } from 'vitest'
import { duration, km, metres, percent, slug, twistiness } from '../src/ui/format'

describe('duration', () => {
  /**
   * Regression: minutes used to be rounded after `seconds % 3600`, so a value
   * that rounded up to 60 minutes had nothing to carry into. 3599 s rendered as
   * "60 m", and every hour boundary above it was wrong the same way — 7199 s
   * came out as "1 h 60 m".
   */
  it('carries a rounded-up minute into the hour', () => {
    expect(duration(3599)).toBe('1 h 00 m')
    expect(duration(3570)).toBe('1 h 00 m')
    expect(duration(7199)).toBe('2 h 00 m')
  })

  it('never renders 60 minutes at any hour boundary', () => {
    for (let h = 0; h < 12; h++) {
      // One second short of the next hour, which is where the rounding lands.
      expect(duration((h + 1) * 3600 - 1)).not.toMatch(/\b60 m\b/)
    }
  })

  it('formats hours and minutes', () => {
    expect(duration(0)).toBe('0 m')
    expect(duration(59)).toBe('1 m')
    expect(duration(600)).toBe('10 m')
    expect(duration(3600)).toBe('1 h 00 m')
    expect(duration(3660)).toBe('1 h 01 m')
    expect(duration(9000)).toBe('2 h 30 m')
  })

  it('shows a dash rather than a number it cannot trust', () => {
    expect(duration(undefined)).toBe('—')
    expect(duration(NaN)).toBe('—')
    expect(duration(Infinity)).toBe('—')
    expect(duration(-60)).toBe('—')
  })
})

describe('km', () => {
  it('drops the decimal once a route is long enough not to need it', () => {
    expect(km(1234)).toBe('1.2 km')
    expect(km(9999)).toBe('10.0 km')
    expect(km(10_000)).toBe('10 km')
    expect(km(123_456)).toBe('123 km')
  })

  it('shows a dash for a distance that is not a number', () => {
    expect(km(NaN)).toBe('—')
  })
})

describe('percent, metres and twistiness', () => {
  it('formats ordinary values', () => {
    expect(percent(0.256)).toBe('26%')
    expect(percent(0)).toBe('0%')
    expect(metres(1234.6)).toBe('1235 m')
    expect(twistiness(72)).toBe('72/100')
  })

  // These render straight into the panels, where "NaN%" would be the visible
  // symptom of an analysis that quietly failed upstream.
  it('shows a dash rather than NaN', () => {
    expect(percent(NaN)).toBe('—')
    expect(metres(NaN)).toBe('—')
    expect(twistiness(NaN)).toBe('—')
  })
})

describe('slug', () => {
  it('makes a filename-safe name', () => {
    expect(slug('Stelvio Pass')).toBe('Stelvio-Pass')
    expect(slug('  Alps / Day 2  ')).toBe('Alps-Day-2')
  })

  it('falls back when the name is empty or all punctuation', () => {
    expect(slug('')).toBe('route')
    expect(slug('   ')).toBe('route')
  })
})
