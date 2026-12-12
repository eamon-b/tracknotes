/**
 * Straight-line navigation maths: the bearing and distance from where the
 * hiker stands to somewhere else, which way that is relative to the way the
 * phone faces, and the point a bearing line reaches.
 *
 * Used by the phone's navigation tools (back to the trail, go to a place,
 * measure between two points, take a bearing on a landmark). Distances are the
 * shared `distance.ts` haversine, so a straight line here and an off-trail
 * distance elsewhere agree to the metre. Bearings are great-circle *initial*
 * bearings in degrees clockwise from true north — over the few kilometres these
 * tools work at, the same as a rhumb line to well under a degree.
 *
 * Nothing here decides anything: it states a direction and a distance, and the
 * hiker chooses whether to walk it.
 */

import { EARTH_RADIUS_METERS, haversineDistance } from './distance';

const RAD = Math.PI / 180;

export interface LatLon {
  lat: number;
  lon: number;
}

/** A degree figure folded into [0, 360). */
export function normaliseDegrees(deg: number): number {
  const d = deg % 360;
  return d < 0 ? d + 360 : d === 0 ? 0 : d;
}

/**
 * Initial great-circle bearing from `from` to `to`, degrees clockwise from
 * true north in [0, 360). Two identical points give 0.
 */
export function initialBearing(from: LatLon, to: LatLon): number {
  const φ1 = from.lat * RAD;
  const φ2 = to.lat * RAD;
  const Δλ = (to.lon - from.lon) * RAD;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  if (x === 0 && y === 0) return 0;
  return normaliseDegrees(Math.atan2(y, x) / RAD);
}

/** Distance (metres) and initial bearing (degrees) from one point to another. */
export interface BearingDistance {
  distanceM: number;
  bearingDeg: number;
}

export function bearingAndDistance(from: LatLon, to: LatLon): BearingDistance {
  return {
    distanceM: haversineDistance(from.lat, from.lon, to.lat, to.lon),
    bearingDeg: initialBearing(from, to),
  };
}

/**
 * Which way a bearing lies relative to the way the phone faces: degrees in
 * (-180, 180], positive to the right (clockwise), 0 dead ahead, 180 behind.
 */
export function relativeBearing(bearingDeg: number, headingDeg: number): number {
  const d = normaliseDegrees(bearingDeg - headingDeg);
  return d > 180 ? d - 360 : d;
}

const COMPASS_16 = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
] as const;

/** The 16-wind compass point a bearing falls in ("N", "NNE", … "NNW"). */
export function compassPoint(bearingDeg: number): string {
  const i = Math.round(normaliseDegrees(bearingDeg) / 22.5) % 16;
  return COMPASS_16[i];
}

/**
 * A bearing as a hiker reads it off a baseplate compass: three-digit whole
 * degrees and the compass point: "045° NE", and north is "000° N", never "360°".
 */
export function formatBearing(bearingDeg: number): string {
  const whole = Math.round(normaliseDegrees(bearingDeg)) % 360;
  return `${String(whole).padStart(3, '0')}° ${compassPoint(whole)}`;
}

/**
 * The point `distanceM` metres from `from` along the great circle that leaves
 * it on `bearingDeg` — the far end of a bearing line drawn on the map.
 */
export function destinationPoint(from: LatLon, bearingDeg: number, distanceM: number): LatLon {
  const δ = distanceM / EARTH_RADIUS_METERS;
  const θ = bearingDeg * RAD;
  const φ1 = from.lat * RAD;
  const λ1 = from.lon * RAD;
  const sinφ2 = Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ);
  const φ2 = Math.asin(Math.max(-1, Math.min(1, sinφ2)));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * sinφ2);
  let lon = λ2 / RAD;
  // Back into [-180, 180) so a line across the antimeridian stays drawable.
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  return { lat: φ2 / RAD, lon };
}

/** A track point carrying its cumulative km, as every built track has. */
export interface KmPoint extends LatLon {
  /** Cumulative distance along the track in km. */
  dist: number;
}

/**
 * The point at `km` along a distance-sorted track, interpolated between the two
 * points either side (the inverse of a snap's `currentKm`). Clamped to the
 * track's ends; null for an empty track.
 *
 * A route break adds no distance, so the two points either side of one share
 * a km and one of the two landings is returned: never a point on the unwalked
 * line between them.
 */
export function pointAtKm(points: readonly KmPoint[], km: number): LatLon | null {
  if (points.length === 0) return null;
  if (km <= points[0].dist) return { lat: points[0].lat, lon: points[0].lon };
  const last = points[points.length - 1];
  if (km >= last.dist) return { lat: last.lat, lon: last.lon };
  // The last index whose km is at or before `km`.
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].dist <= km) lo = mid;
    else hi = mid;
  }
  const a = points[lo];
  const b = points[hi];
  const span = b.dist - a.dist;
  if (span <= 0) return { lat: a.lat, lon: a.lon };
  const t = (km - a.dist) / span;
  return { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) };
}

/**
 * The track's height at `km`, interpolated like `pointAtKm`, or null for an
 * empty track or one without heights. The height a "how much climb to get
 * there" figure starts from: the trail's own elevation data, the same source
 * its waypoints' heights come from, rather than GPS altitude (which on Android
 * is above the ellipsoid, not sea level, and tens of metres out either way).
 */
export function elevationAtKm(points: readonly { dist: number; ele?: number | null }[], km: number): number | null {
  if (points.length === 0) return null;
  const at = (i: number) => {
    const e = points[i].ele;
    return typeof e === 'number' && Number.isFinite(e) ? e : null;
  };
  if (km <= points[0].dist) return at(0);
  const lastIndex = points.length - 1;
  if (km >= points[lastIndex].dist) return at(lastIndex);
  let lo = 0;
  let hi = lastIndex;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].dist <= km) lo = mid;
    else hi = mid;
  }
  const a = at(lo);
  const b = at(hi);
  if (a == null || b == null) return a ?? b;
  const span = points[hi].dist - points[lo].dist;
  return span <= 0 ? a : a + ((km - points[lo].dist) / span) * (b - a);
}
