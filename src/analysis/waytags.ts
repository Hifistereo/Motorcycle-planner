import type { RouteSegment } from '../types'

export type RoadClass =
  | 'motorway'
  | 'trunk'
  | 'primary'
  | 'secondary'
  | 'tertiary'
  | 'unclassified'
  | 'residential'
  | 'service'
  | 'track'
  | 'other'

export type SurfaceClass = 'paved' | 'unpaved' | 'unknown'

export interface WayTagBreakdown {
  /**
   * False when the server returned no `messages` block — every surface and
   * road-class figure below is then unknown rather than zero, and the UI must
   * say so instead of implying a fully paved route.
   */
  available: boolean
  /** Metres per road class. */
  roadClass: Record<RoadClass, number>
  /** Metres per surface class. */
  surface: Record<SurfaceClass, number>
  /** Metres on tracks of each `tracktype=gradeN`, index 1..5. */
  trackGrade: Record<number, number>
  /** Metres on ways whose `smoothness` is worse than `intermediate`. */
  roughMetres: number
  /** Metres covered by segments that carried tags at all. */
  taggedMetres: number
  /** Highest `tracktype=gradeN` encountered, 0 when none. */
  worstTrackGrade: number
}

const PAVED = new Set([
  'paved',
  'asphalt',
  'concrete',
  'concrete:plates',
  'concrete:lanes',
  'paving_stones',
  'chipseal',
  'sett',
  'cobblestone',
  'metal',
  'wood',
])

const UNPAVED = new Set([
  'unpaved',
  'gravel',
  'fine_gravel',
  'compacted',
  'dirt',
  'earth',
  'ground',
  'sand',
  'mud',
  'grass',
  'grass_paver',
  'pebblestone',
  'rock',
  'stone',
  'clay',
  'woodchips',
])

const ROUGH_SMOOTHNESS = new Set([
  'bad',
  'very_bad',
  'horrible',
  'very_horrible',
  'impassable',
])

export function wayTagBreakdown(segments: RouteSegment[]): WayTagBreakdown {
  const breakdown: WayTagBreakdown = {
    available: segments.length > 0,
    roadClass: {
      motorway: 0,
      trunk: 0,
      primary: 0,
      secondary: 0,
      tertiary: 0,
      unclassified: 0,
      residential: 0,
      service: 0,
      track: 0,
      other: 0,
    },
    surface: { paved: 0, unpaved: 0, unknown: 0 },
    trackGrade: {},
    roughMetres: 0,
    taggedMetres: 0,
    worstTrackGrade: 0,
  }

  for (const seg of segments) {
    const d = seg.distance
    if (!(d > 0)) continue
    breakdown.taggedMetres += d
    breakdown.roadClass[roadClassOf(seg.tags['highway'])] += d
    breakdown.surface[surfaceClassOf(seg.tags)] += d

    const grade = trackGradeOf(seg.tags['tracktype'])
    if (grade) {
      breakdown.trackGrade[grade] = (breakdown.trackGrade[grade] ?? 0) + d
      breakdown.worstTrackGrade = Math.max(breakdown.worstTrackGrade, grade)
    }
    if (isRough(seg.tags)) breakdown.roughMetres += d
  }

  return breakdown
}

export function roadClassOf(highway: string | undefined): RoadClass {
  if (!highway) return 'other'
  const base = highway.replace(/_link$/, '')
  switch (base) {
    case 'motorway':
    case 'trunk':
    case 'primary':
    case 'secondary':
    case 'tertiary':
    case 'unclassified':
    case 'residential':
    case 'service':
    case 'track':
      return base
    case 'living_street':
      return 'residential'
    default:
      return 'other'
  }
}

export function isRough(tags: Record<string, string>): boolean {
  return ROUGH_SMOOTHNESS.has(tags['smoothness'] ?? '')
}

export function surfaceClassOf(tags: Record<string, string>): SurfaceClass {
  const surface = tags['surface']
  if (surface) {
    if (PAVED.has(surface)) return 'paved'
    if (UNPAVED.has(surface)) return 'unpaved'
  }
  // An untagged track is far more often unpaved than not. Every other untagged
  // road stays unknown: assuming it is paved is how riders end up on gravel.
  return tags['highway'] === 'track' ? 'unpaved' : 'unknown'
}

export function trackGradeOf(tracktype: string | undefined): number {
  const m = tracktype?.match(/^grade([1-5])$/)
  return m ? Number(m[1]) : 0
}

/** "28% unpaved · 38% unknown", or undefined when the server sent no tags. */
export function describeSurface(b: WayTagBreakdown): string | undefined {
  if (!b.available) return undefined
  const pct = (ratio: number) => `${Math.round(ratio * 100)}%`
  const unknown = unknownSurfaceRatio(b)
  return `${pct(unpavedRatio(b))} unpaved${unknown >= 0.005 ? ` · ${pct(unknown)} unknown surface` : ''}`
}

/**
 * Share of the whole tagged route known to be unpaved, 0..1. Roads without
 * surface data count towards the length but not as unpaved, so read this
 * together with `unknownSurfaceRatio`.
 */
export function unpavedRatio(b: WayTagBreakdown): number {
  return b.taggedMetres > 0 ? b.surface.unpaved / b.taggedMetres : 0
}

/** Share of the tagged route whose surface nobody has recorded, 0..1. */
export function unknownSurfaceRatio(b: WayTagBreakdown): number {
  return b.taggedMetres > 0 ? b.surface.unknown / b.taggedMetres : 0
}

/** Share of the tagged route on small roads (tertiary and below), 0..1. */
export function smallRoadRatio(b: WayTagBreakdown): number {
  if (!b.taggedMetres) return 0
  const small =
    b.roadClass.tertiary +
    b.roadClass.unclassified +
    b.roadClass.residential +
    b.roadClass.service +
    b.roadClass.track
  return small / b.taggedMetres
}

/** Share of the tagged route on motorway or trunk, 0..1. */
export function bigRoadRatio(b: WayTagBreakdown): number {
  if (!b.taggedMetres) return 0
  return (b.roadClass.motorway + b.roadClass.trunk) / b.taggedMetres
}
