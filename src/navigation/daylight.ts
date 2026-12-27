import type { Position } from '../types'

const rad = (deg: number) => (deg * Math.PI) / 180

/** Height of the sun above the horizon in degrees, good to about half a degree. */
export function sunHeight([lon, lat]: Position, when: Date): number {
  const days = when.getTime() / 86_400_000 - 10957.5 // since noon on 1 January 2000
  const anomaly = rad(357.529 + 0.98560028 * days)
  const longitude = rad(280.459 + 0.98564736 * days + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly))
  const tilt = rad(23.439)
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(longitude), Math.cos(longitude))
  const declination = Math.asin(Math.sin(tilt) * Math.sin(longitude))
  const siderealDeg = (18.697374558 + 24.06570982441908 * days) * 15 + lon
  const hour = rad(siderealDeg) - ascension
  return (Math.asin(Math.sin(rad(lat)) * Math.sin(declination) +
    Math.cos(rad(lat)) * Math.cos(declination) * Math.cos(hour)) * 180) / Math.PI
}

/** Dark enough that a bright screen dazzles. */
export const isDark = (at: Position, when: Date) => sunHeight(at, when) < -3
