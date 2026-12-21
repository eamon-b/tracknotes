/**
 * What a tap does to the route being drawn, in each of the builder's modes.
 *
 * Pure: points in, points out. `use-route-builder` holds the state and asks the
 * path router. One tap can add two points: when a leg along the trail or a path
 * starts from somewhere off it, a straight hop to it comes first, so the route
 * never claims there is something to walk on where there is not.
 */

import { haversineDistance } from '@lib/distance';
import type { PathRoute } from '@lib/path-network';
import type { PathRouterFailure } from '../../services/path-router';
import {
  classifyTap,
  passesAt,
  SNAP_THRESHOLD_M,
  type RouteLegMode,
  type RoutePointInput,
  type RouteTrackPoint,
} from './route-geometry';

export interface LatLon {
  lat: number;
  lon: number;
}

/** The modes in the order the bar shows them, with its words for them. */
export const BUILDER_MODES: readonly { mode: RouteLegMode; label: string; hint: string }[] = [
  { mode: 'trail', label: 'Trail', hint: 'Follows this guide’s route' },
  { mode: 'path', label: 'Paths', hint: 'Follows mapped OpenStreetMap paths and roads' },
  { mode: 'straight', label: 'Straight', hint: 'Straight lines between your taps' },
];

/** What the bar says when a leg along paths could not be found. */
export const PATH_FAILURE_TEXT: Record<PathRouterFailure, string> = {
  'no-path-at-start': 'No mapped path near the last point.',
  'no-path-at-end': 'No mapped path near that tap.',
  'not-connected': 'No mapped paths join these two points.',
  'no-map': 'The map here isn’t on this phone and couldn’t be fetched, so paths can’t be followed.',
  'too-far': 'Too far to follow paths in one go. Tap somewhere nearer first.',
};

/** Nearer than this, a point is on the trail or path already and needs no hop. */
const HOP_M = 10;

function metresApart(a: LatLon, b: LatLon): number {
  return haversineDistance(a.lat, a.lon, b.lat, b.lon);
}

/** A point where it was tapped, reached in a straight line. */
export function addStraight(points: readonly RoutePointInput[], tap: LatLon): RoutePointInput[] {
  const point: RoutePointInput = { kind: 'sketch', lat: tap.lat, lon: tap.lon, km: null };
  if (points.length > 0) point.leg = { mode: 'straight' };
  return [...points, point];
}

/**
 * A point on the trail at the place nearest the tap, however far that is: in
 * this mode the hiker has said the trail is what they mean. Where the trail
 * passes a place twice, the pass that makes the leg shorter is taken.
 */
export function addAlongTrail(
  points: readonly RoutePointInput[],
  tap: LatLon,
  track: RouteTrackPoint[],
  breakStarts: ReadonlySet<number>,
): RoutePointInput[] {
  const target = classifyTap(tap.lat, tap.lon, track, Infinity, breakStarts);
  if (target.kind !== 'snap') return points as RoutePointInput[]; // no track at all
  if (points.length === 0) return [target];

  const before = points.slice(0, -1);
  let from = points[points.length - 1];
  let hop: RoutePointInput | null = null;
  if (from.kind !== 'snap') {
    const on = classifyTap(from.lat, from.lon, track, Infinity, breakStarts);
    if (metresApart(from, on) <= HOP_M) from = { ...on, ...(from.leg && { leg: from.leg }) };
    else hop = { ...on, leg: { mode: 'straight' } };
  }
  const start = hop ?? from;
  // The km a trail leg already arrives at is settled; any other can be either pass.
  const starts =
    start.leg?.mode === 'trail' ? [start.km as number] : passesAt(track, start, breakStarts);
  let best = { a: start.km as number, b: target.km as number };
  let bestKm = Infinity;
  for (const b of passesAt(track, target, breakStarts)) {
    for (const a of starts) {
      if (Math.abs(a - b) < bestKm) {
        bestKm = Math.abs(a - b);
        best = { a, b };
      }
    }
  }
  const settled = { ...start, km: best.a };
  return [
    ...before,
    ...(hop ? [from, settled] : [settled]),
    { ...target, km: best.b, leg: { mode: 'trail' } },
  ];
}

/** A point on a path, reached along the way the router found from the last one. */
export function addAlongPath(
  points: readonly RoutePointInput[],
  route: PathRoute,
): RoutePointInput[] {
  const next = [...points];
  const last = points[points.length - 1];
  if (last && metresApart(last, route.start) > HOP_M) {
    next.push(addStraight(points, route.start)[points.length]);
  }
  next.push({
    kind: 'sketch',
    lat: route.end.lat,
    lon: route.end.lon,
    km: null,
    leg: {
      mode: 'path',
      km: route.distanceKm,
      path: route.points.map((p) => [p.lon, p.lat]),
    },
  });
  return next;
}

/**
 * The first point, at the hiker's position: on the trail when they are drawing
 * along it and are at it, else exactly where they are.
 */
export function startAtPosition(
  position: LatLon,
  mode: RouteLegMode,
  track: RouteTrackPoint[],
  breakStarts: ReadonlySet<number>,
): RoutePointInput[] {
  if (mode !== 'trail') return addStraight([], position);
  return [classifyTap(position.lat, position.lon, track, SNAP_THRESHOLD_M, breakStarts)];
}
