import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MOTORCYCLE_PROFILE_TEXT } from '../src/routing/brouter/profileText'

/**
 * BRouter validates every `key=value` in a profile against `lookups.dat`, a
 * fixed dictionary shipped with the routing data, and refuses to parse the
 * whole profile if one is unknown. Nothing else in this suite parses the
 * profile, so without this test a typo — or an OSM value BRouter does not
 * model — ships silently and the app is dead on arrival against a real server.
 *
 * That is not hypothetical: `surface=concrete:plates` got this far and the
 * first live run came back with
 *   ParseException at line 121: unknown lookup value: concrete:plates
 *
 * The subtlety that caused it: values sharing a line in lookups.dat are
 * ALIASES, and only the first is canonical. BRouter normalises the alias away
 * before a profile ever sees the tag, so `concrete:plates` is unaddressable
 * even though it appears in the file.
 *
 * lookups.dat is vendored from abrensch/brouter (misc/profiles2/lookups.dat).
 * Refresh it if BRouter's lookup version changes.
 */
const LOOKUPS = readFileSync(join(import.meta.dirname, 'fixtures/lookups.dat'), 'utf8')

/**
 * Pseudo-tags BRouter provides itself rather than reading from OSM, so they
 * never appear in lookups.dat. moped.brf and car-vario.brf use them too.
 */
const BUILT_IN_WAY_VARIABLES = new Set(['reversedirection'])

interface Lookups {
  /** context -> key -> canonical values */
  byContext: Map<string, Map<string, Set<string>>>
  version: string
}

function parseLookups(text: string): Lookups {
  const byContext = new Map<string, Map<string, Set<string>>>()
  let context = 'global'
  let version = 'unknown'

  for (const raw of text.split('\n')) {
    const line = raw.trimEnd()
    if (line.startsWith('---lookupversion:')) {
      version = line.split(':')[1]!.trim()
      continue
    }
    if (line.startsWith('---context:')) {
      context = line.split(':')[1]!.trim()
      continue
    }
    const match = /^([A-Za-z0-9_:]+);\d+\s+(.*)$/.exec(line)
    if (!match) continue

    const key = match[1]!
    // First token is canonical; the rest are aliases BRouter folds into it.
    const canonical = match[2]!.split(/\s+/)[0]!
    const keys = byContext.get(context) ?? new Map<string, Set<string>>()
    const values = keys.get(key) ?? new Set<string>()
    values.add(canonical)
    keys.set(key, values)
    byContext.set(context, keys)
  }
  return { byContext, version }
}

interface Reference {
  line: number
  context: string
  key: string
  value: string
}

/** Every `key=value` the profile tests, with the context it sits in. */
function tagReferences(profile: string): Reference[] {
  const refs: Reference[] = []
  let context = 'global'

  profile.split('\n').forEach((raw, index) => {
    if (raw.startsWith('---context:')) {
      context = raw.split(':')[1]!.trim().split(/\s+/)[0]!
      return
    }
    const code = raw.split('#')[0]!
    for (const m of code.matchAll(/\b([a-z_][a-z0-9_:]*)=([A-Za-z0-9_:./|-]*)/g)) {
      // `key=` with no value is the "is this tag absent" test, and `a|b` is a
      // set of alternatives that each need checking.
      for (const value of m[2]!.split('|')) {
        refs.push({ line: index + 1, context, key: m[1]!, value })
      }
    }
  })
  return refs
}

const lookups = parseLookups(LOOKUPS)
const refs = tagReferences(MOTORCYCLE_PROFILE_TEXT).filter((r) => r.context !== 'global')

describe('motorcycle.brf against BRouter lookups', () => {
  it('reads a lookup table to check against', () => {
    expect(lookups.version).toBe('11')
    expect(lookups.byContext.get('way')?.get('highway')?.size).toBeGreaterThan(10)
    expect(lookups.byContext.get('node')?.size).toBeGreaterThan(0)
    expect(refs.length).toBeGreaterThan(50)
  })

  it('names only tag keys BRouter knows', () => {
    const unknown = refs.filter(
      (r) =>
        !BUILT_IN_WAY_VARIABLES.has(r.key) && !lookups.byContext.get(r.context)?.has(r.key),
    )
    expect(
      unknown.map((r) => `line ${r.line} (${r.context}): ${r.key}`),
      'unknown tag keys make BRouter refuse the whole profile',
    ).toEqual([])
  })

  it('names only canonical tag values, never aliases', () => {
    const unknown = refs.filter((r) => {
      if (r.value === '' || BUILT_IN_WAY_VARIABLES.has(r.key)) return false
      const values = lookups.byContext.get(r.context)?.get(r.key)
      if (!values) return false // key problems are the other test's business
      return !values.has(r.value)
    })
    expect(
      unknown.map((r) => `line ${r.line} (${r.context}): ${r.key}=${r.value}`),
      'an alias such as surface=concrete:plates is a parse error, not a no-op',
    ).toEqual([])
  })

  it('still tests the surfaces the analysis reports on', () => {
    // Guards against "fixing" a parse error by deleting the check entirely.
    const surfaces = new Set(
      refs.filter((r) => r.key === 'surface').map((r) => r.value),
    )
    for (const value of ['asphalt', 'paved', 'concrete', 'gravel', 'unpaved', 'ground']) {
      expect(surfaces, `surface=${value} should be classified`).toContain(value)
    }
  })

  it('treats an untagged track as unpaved, as the analysis does', () => {
    // The router and src/analysis/waytags.ts must agree about what a bare
    // `highway=track` is. They did not: the analysis called it unpaved while
    // the profile left it at a neutral cost, so a loop generated with the
    // Surface slider on Paved came back 7% track and 6% unpaved.
    expect(MOTORCYCLE_PROFILE_TEXT).toMatch(
      /assign\s+untagged_track\s*=\s*and\s+surface=\s+highway=track/,
    )
  })

  it('folds untagged tracks into the unpaved predicate', () => {
    expect(MOTORCYCLE_PROFILE_TEXT).toMatch(
      /assign\s+assumed_unpaved\s*=\s*or\s+isunpaved\s+untagged_track/,
    )
  })

  it('costs surface off assumed_unpaved, not isunpaved', () => {
    // Switching this back to isunpaved would silently reopen the hole, since
    // both predicates exist and either parses.
    const surfacecost = /assign\s+surfacecost\b([\s\S]*?)\n\n/.exec(MOTORCYCLE_PROFILE_TEXT)?.[1]
    expect(surfacecost, 'surfacecost block not found').toBeTruthy()
    expect(surfacecost).toContain('assumed_unpaved')
    expect(surfacecost).not.toMatch(/\bswitch\s+isunpaved\b/)
  })

  it('declares both contexts BRouter requires', () => {
    expect(MOTORCYCLE_PROFILE_TEXT).toContain('---context:way')
    expect(MOTORCYCLE_PROFILE_TEXT).toContain('---context:node')
  })
})
