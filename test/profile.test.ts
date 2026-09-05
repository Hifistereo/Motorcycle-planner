import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MOTORCYCLE_PROFILE_TEXT } from '../src/routing/brouter/profileText'

// Public server lookup snapshot, https://brouter.de/brouter/profiles2/lookups.dat
// captured 2026-09-05. Values after the first are aliases, invalid in expressions.
describe('motorcycle profile lookup compatibility', () => {
  it('only references canonical lookup values in each context', () => {
    const lookup = readFileSync(new URL('./fixtures/brouter-lookups.dat', import.meta.url), 'utf8')
    const contexts = new Map<string, Map<string, Set<string>>>()
    let context = ''
    for (const line of lookup.split(/\r?\n/)) {
      if (line.startsWith('---context:')) {
        context = line.slice(11).trim()
        contexts.set(context, new Map())
      }
      const match = /^(\S+);\d+\s+(\S+)/.exec(line)
      if (!match || !contexts.has(context)) continue
      const tags = contexts.get(context)!
      const values = tags.get(match[1]!) ?? new Set<string>()
      values.add(match[2]!)
      tags.set(match[1]!, values)
    }
    for (const raw of MOTORCYCLE_PROFILE_TEXT.split(/\r?\n/)) {
      const line = raw.split('#')[0]!
      if (line.startsWith('---context:')) context = line.slice(11).trim()
      for (const match of line.matchAll(/([\w:]+)=([^\s()]*)/g)) {
        const values = contexts.get(context)?.get(match[1]!)
        if (!values) continue // Built-in lookups such as reversedirection.
        for (const value of match[2]!.split('|').filter(Boolean)) {
          expect(values.has(value), `${context}: ${match[1]}=${value} is not canonical`).toBe(true)
        }
      }
    }
    expect(contexts.has('way')).toBe(true)
  })
})
