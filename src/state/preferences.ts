import { isValidLonLat } from '../analysis/geo'
import type { RouteCriteria } from '../criteria/schema'
import { parseCriteria } from '../criteria/validate'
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
  if (!v || !isValidLonLat(v.lon, v.lat) || !inRange(v.zoom, 0, 24)) return DEFAULT_VIEWPORT
  return { lon: v.lon as number, lat: v.lat as number, zoom: v.zoom }
}

export function saveViewport(view: MapViewport): boolean {
  return writeStored(VIEW_KEY, view)
}

export function loadCriteria(): RouteCriteria | undefined {
  return parseCriteria(readStored(CRITERIA_KEY))
}

export function saveCriteria(criteria: RouteCriteria): boolean {
  return writeStored(CRITERIA_KEY, criteria)
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && value >= min && value <= max
}
