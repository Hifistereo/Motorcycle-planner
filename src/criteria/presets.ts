import type { RouteCriteria } from './schema'

export interface Preset {
  id: string
  name: string
  blurb: string
  criteria: RouteCriteria
}

/**
 * Six presets spanning the two axes: the first four vary curviness on paved
 * roads, the last two open up surface and technical difficulty.
 */
export const PRESETS: Preset[] = [
  {
    id: 'fast',
    name: 'Fast',
    blurb: 'Get there. Main roads, motorways allowed.',
    criteria: {
      curviness: 0,
      smallRoads: 10,
      unpaved: 0,
      difficulty: 1,
      avoidMotorways: false,
      avoidTolls: false,
      avoidFerries: false,
      avoidUrban: false,
    },
  },
  {
    id: 'touring',
    name: 'Touring',
    blurb: 'Pleasant progress on decent roads, motorways skipped.',
    criteria: {
      curviness: 40,
      smallRoads: 45,
      unpaved: 0,
      difficulty: 2,
      avoidMotorways: true,
      avoidTolls: true,
      avoidFerries: false,
      avoidUrban: false,
    },
  },
  {
    id: 'curvy',
    name: 'Curvy',
    blurb: 'Prefers bends over speed. Sealed secondary and tertiary roads.',
    criteria: {
      curviness: 70,
      smallRoads: 65,
      unpaved: 0,
      difficulty: 2,
      avoidMotorways: true,
      avoidTolls: true,
      avoidFerries: false,
      avoidUrban: true,
    },
  },
  {
    id: 'extra-curvy',
    name: 'Extra Curvy',
    blurb: 'Maximum bends. Accepts detours and narrow lanes.',
    criteria: {
      curviness: 100,
      smallRoads: 85,
      unpaved: 15,
      difficulty: 3,
      avoidMotorways: true,
      avoidTolls: true,
      avoidFerries: false,
      avoidUrban: true,
    },
  },
  {
    id: 'adventure-light',
    name: 'Adventure Light',
    blurb: 'Some gravel and good tracks. Road-biased bikes welcome.',
    criteria: {
      curviness: 70,
      smallRoads: 85,
      unpaved: 60,
      difficulty: 3,
      maxTrackGrade: 2,
      avoidMotorways: true,
      avoidTolls: true,
      avoidFerries: false,
      avoidUrban: true,
    },
  },
  {
    id: 'adventure',
    name: 'Adventure',
    blurb: 'Seeks unpaved. Rough tracks, for bikes and riders that want them.',
    criteria: {
      curviness: 60,
      smallRoads: 95,
      unpaved: 100,
      difficulty: 5,
      maxTrackGrade: 4,
      avoidMotorways: true,
      avoidTolls: true,
      avoidFerries: false,
      avoidUrban: true,
    },
  },
]

export function findPreset(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id)
}

/** Named rather than indexed, so reordering PRESETS cannot change the default. */
export const DEFAULT_CRITERIA: RouteCriteria =
  findPreset('curvy')?.criteria ?? PRESETS[0]!.criteria
