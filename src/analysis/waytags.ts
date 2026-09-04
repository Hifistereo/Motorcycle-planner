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
    if (grade) breakdown.worstTrackGrade = Math.max(breakdown.worstTrackGrade, grade)
    const smoothness = seg.tags['smoothness']
    if (smoothness && ROUGH_SMOOTHNESS.has(smoothness)) breakdown.roughMetres += d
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

export function surfaceClassOf(tags: Record<string, string>): SurfaceClass {
  const surface = tags['surface']
  if (surface) {
    if (PAVED.has(surface)) return 'paved'
    if (UNPAVED.has(surface)) return 'unpaved'
  }
  // An untagged track is far more often unpaved than not; an untagged
  // classified road is far more often sealed. Anything else stays unknown.
  //
  // The second half of that was described here but never implemented — the
  // branch returned 'unknown', exactly like the fallthrough below it. Untagged
  // classified roads therefore fell out of unpavedRatio's denominator
  // altogether, so a route that is mostly untagged asphalt with one gravel
  // stretch reported as almost entirely unpaved.
  const highway = tags['highway']
  if (highway === 'track') return 'unpaved'
  if (highway && roadClassOf(highway) !== 'other') return 'paved'
  return 'unknown'
}

function trackGradeOf(tracktype: string | undefined): number {
  const m = tracktype?.match(/^grade([1-5])$/)
  return m ? Number(m[1]) : 0
}

/** Share of the tagged route on unpaved surfaces, 0..1. */
export function unpavedRatio(b: WayTagBreakdown): number {
  const known = b.surface.paved + b.surface.unpaved
  return known > 0 ? b.surface.unpaved / known : 0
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
