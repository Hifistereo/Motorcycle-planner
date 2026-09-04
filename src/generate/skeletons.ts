import { toDeg, wrap360 } from '../math'

/**
 * Loop skeletons in a unit frame: the start sits at the origin, +y points along
 * the requested direction of travel and +x is to its right. Multiplying by a
 * scale in metres and rotating by a bearing gives real via points.
 *
 * This replaces the obvious "put N points on a circle of radius target / 2pi"
 * approach, which mispredicts length badly — the start is not on that circle,
 * so the ride out to it and back is unaccounted for.
 */
export interface Skeleton {
  id: string
  name: string
  /** Via points between start and return, in unit coordinates. */
  points: Array<[number, number]>
}

export const SKELETONS: Skeleton[] = [
  {
    id: 'triangle',
    name: 'Triangle',
    points: [
      [0.5, 0.87],
      [-0.5, 0.87],
    ],
  },
  {
    id: 'wide-triangle',
    name: 'Wide triangle',
    points: [
      [0.9, 0.6],
      [-0.9, 0.6],
    ],
  },
  {
    id: 'diamond',
    name: 'Diamond',
    points: [
      [0.6, 0.5],
      [0, 1.1],
      [-0.6, 0.5],
    ],
  },
  {
    id: 'asymmetric',
    name: 'Asymmetric loop',
    points: [
      [0.75, 0.35],
      [0.35, 1.0],
      [-0.55, 0.7],
    ],
  },
]

/**
 * Perimeter of the closed polygon start -> points -> start, in unit lengths.
 * `scale = targetDistance / perimeterFactor` is the first guess at how big the
 * loop must be; the adaptive pass then corrects for how much the actual road
 * network wanders.
 */
export function perimeterFactor(skeleton: Skeleton): number {
  const ring: Array<[number, number]> = [[0, 0], ...skeleton.points, [0, 0]]
  let total = 0
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1]!
    const b = ring[i]!
    total += Math.hypot(b[0] - a[0], b[1] - a[1])
  }
  return total
}

/** Convert a unit point to a bearing (deg) and distance (m) from the start. */
export function toPolar(
  point: [number, number],
  scaleM: number,
  rotationDeg: number,
): { bearing: number; distance: number } {
  const [x, y] = point
  // Bearings run clockwise from north, so atan2(x, y) rather than atan2(y, x).
  const bearing = wrap360(toDeg(Math.atan2(x, y)) + rotationDeg)
  return { bearing, distance: Math.hypot(x, y) * scaleM }
}
