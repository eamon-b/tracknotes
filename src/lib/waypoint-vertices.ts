/**
 * Put a point on the line beside each waypoint that sits along a long straight
 * step of it.
 *
 * `buildTrail` places a waypoint at the nearest *point* of the track. On a
 * recording those are metres apart, but a route drawn in a planner may go
 * kilometres between two, and a campsite right beside such a leg is then far
 * from both ends: listed as off the trail, or at the wrong km. A point on the
 * leg itself changes neither the line nor its length. Imports only: the
 * curated tracks are what the committed data was built from.
 */

import { haversineDistance } from './distance';
import { snapToTrail } from './position-on-trail';
import type { GpxPoint } from './types';

/** Steps shorter than this place a waypoint closely enough from their own ends. */
const LONG_STEP_METERS = 100;

const METERS_PER_DEGREE_LAT = 111_000;

/** `points` with one added on every long step that passes within `radiusMeters` of a waypoint. */
export function addWaypointVertices(
  points: GpxPoint[],
  waypoints: readonly { lat: number; lon: number }[],
  radiusMeters: number
): GpxPoint[] {
  if (waypoints.length === 0) return points;
  const latMargin = radiusMeters / METERS_PER_DEGREE_LAT;
  const result: GpxPoint[] = [];
  points.forEach((a, i) => {
    result.push(a);
    const b = points[i + 1];
    if (!b || haversineDistance(a.lat, a.lon, b.lat, b.lon) < LONG_STEP_METERS) return;
    const south = Math.min(a.lat, b.lat) - latMargin;
    const north = Math.max(a.lat, b.lat) + latMargin;
    // `dist` runs 0 to 1 along the step, so the snap's km is the fraction of it.
    const step = [
      { lat: a.lat, lon: a.lon, dist: 0 },
      { lat: b.lat, lon: b.lon, dist: 1 },
    ];
    const fractions = new Set<number>();
    for (const wp of waypoints) {
      if (wp.lat < south || wp.lat > north) continue;
      const snap = snapToTrail(wp.lat, wp.lon, step);
      if (snap && snap.offTrailMeters <= radiusMeters && snap.currentKm > 0 && snap.currentKm < 1) {
        fractions.add(snap.currentKm);
      }
    }
    for (const t of [...fractions].sort((x, y) => x - y)) result.push(pointAlong(a, b, t));
  });
  return result.length === points.length ? points : result;
}

function pointAlong(a: GpxPoint, b: GpxPoint, t: number): GpxPoint {
  // The short way round, across the antimeridian if need be.
  const deltaLon = ((b.lon - a.lon + 540) % 360) - 180;
  const lon = a.lon + deltaLon * t;
  return {
    lat: a.lat + (b.lat - a.lat) * t,
    lon: lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon,
    ele: a.ele + (b.ele - a.ele) * t,
    time: null,
    ...(a.eleMissing || b.eleMissing ? { eleMissing: true as const } : {}),
  };
}
