import type { RouteCriteria } from '../criteria/schema'
import { readStored, writeStored } from './deviceStorage'

const VIEW_KEY = 'map-view:v1'
const CRITERIA_KEY = 'criteria:v1'

export interface MapViewport {
  lon: number
  lat: number
  zoom: number
}

/** Riga, zoomed out far enough to show Latvia. */
export const DEFAULT_VIEWPORT: MapViewport = { lon: 24.1052, lat: 56.9496, zoom: 6.5 }

/** Where the map was last left on this device, or Latvia on a first visit. */
export function loadViewport(): MapViewport {
  const v = asRecord(readStored(VIEW_KEY))
  if (!v || !inRange(v.lon, -180, 180) || !inRange(v.lat, -90, 90) || !inRange(v.zoom, 0, 24)) {
    return DEFAULT_VIEWPORT
  }
  return { lon: v.lon, lat: v.lat, zoom: v.zoom }
}

export function saveViewport(view: MapViewport): boolean {
  return writeStored(VIEW_KEY, view)
}

export function loadCriteria(): RouteCriteria | undefined {
  return readCriteria(readStored(CRITERIA_KEY))
}

export function saveCriteria(criteria: RouteCriteria): boolean {
  return writeStored(CRITERIA_KEY, criteria)
}

/** Rebuilds criteria field by field, so nothing unexpected reaches the router. */
export function readCriteria(value: unknown): RouteCriteria | undefined {
  const c = asRecord(value)
  if (!c) return undefined
  const { curviness, smallRoads, unpaved, difficulty, maxTrackGrade } = c
  if (!inRange(curviness, 0, 100) || !inRange(smallRoads, 0, 100) || !inRange(unpaved, 0, 100)) return undefined
  if (!isLevel(difficulty)) return undefined
  if (maxTrackGrade !== undefined && !isLevel(maxTrackGrade)) return undefined
  const { avoidMotorways, avoidTolls, avoidFerries, avoidUrban } = c
  if (typeof avoidMotorways !== 'boolean' || typeof avoidTolls !== 'boolean') return undefined
  if (typeof avoidFerries !== 'boolean' || typeof avoidUrban !== 'boolean') return undefined
  return {
    curviness,
    smallRoads,
    unpaved,
    difficulty,
    ...(maxTrackGrade !== undefined ? { maxTrackGrade } : {}),
    avoidMotorways,
    avoidTolls,
    avoidFerries,
    avoidUrban,
  }
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && value >= min && value <= max
}

const isLevel = (value: unknown): value is 1 | 2 | 3 | 4 | 5 =>
  inRange(value, 1, 5) && Number.isInteger(value)
