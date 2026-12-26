import { DEFAULT_CRITERIA } from './presets'
import type { RouteCriteria } from './schema'

/**
 * Criteria from a link or from storage. Missing fields take their default, so
 * older data keeps loading; a value that is present but wrong means the data is
 * damaged, and routing on a guess would be worse than saying so.
 */
export function parseCriteria(value: unknown): RouteCriteria | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as Partial<Record<keyof RouteCriteria, unknown>>
  const out: RouteCriteria = { ...DEFAULT_CRITERIA }

  for (const key of ['curviness', 'smallRoads', 'unpaved'] as const) {
    const v = raw[key] ?? out[key]
    if (typeof v !== 'number' || !(v >= 0 && v <= 100)) return undefined
    out[key] = v
  }
  for (const key of ['avoidMotorways', 'avoidTolls', 'avoidFerries', 'avoidUrban'] as const) {
    const v = raw[key] ?? out[key]
    if (typeof v !== 'boolean') return undefined
    out[key] = v
  }
  const difficulty = raw.difficulty ?? out.difficulty
  if (!isLevel(difficulty)) return undefined
  out.difficulty = difficulty
  if (raw.maxTrackGrade != null) {
    if (!isLevel(raw.maxTrackGrade)) return undefined
    out.maxTrackGrade = raw.maxTrackGrade
  }
  return out
}

const isLevel = (v: unknown): v is 1 | 2 | 3 | 4 | 5 =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5
