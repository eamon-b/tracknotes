/**
 * The next place ahead where the walking asks for a decision: a junction, a
 * ford or a marked hazard, or the point where an alternate or side trip leaves
 * the route.
 *
 * Read off the trail as the guide holds it — direction applied, so "ahead"
 * means a larger km in the travelled direction, whichever way that is.
 * Waypoints count by their own `type` (exact, from `DECISION_POINT_TYPES`: a
 * gate or a stile shares the junction's glyph but asks nothing of the hiker),
 * and the variants by their junction on the main route (`startDistance`). A
 * variant hanging off another alternate (`parent`) is left out: its km is
 * measured along that alternate, not the route the hiker's km is on.
 *
 * It names the place and where it is; what to do there is the hiker's call.
 */

import { pointAtKm, type KmPoint, type LatLon } from './nav-geometry';

export type DecisionPointKind = 'junction' | 'ford' | 'hazard';

/** Waypoint types that mark a decision, and what kind each is. */
export const DECISION_POINT_TYPES: Readonly<Record<string, DecisionPointKind>> = {
  junction: 'junction',
  fork: 'junction',
  'side-trip': 'junction',
  'inlet-crossing': 'ford',
  ford: 'ford',
  'river-crossing': 'ford',
  'creek-crossing': 'ford',
  hazard: 'hazard',
  danger: 'hazard',
  warning: 'hazard',
};

/** The decision kind of a waypoint type, or null when it marks none. */
export function decisionPointKind(type: string | undefined): DecisionPointKind | null {
  if (!type || !Object.prototype.hasOwnProperty.call(DECISION_POINT_TYPES, type)) return null;
  return DECISION_POINT_TYPES[type];
}

export interface DecisionPoint extends LatLon {
  kind: DecisionPointKind;
  name: string;
  /** Km along the guide's (direction-applied) route. */
  km: number;
  /** Where it came from: a waypoint, or a variant's junction. */
  source: 'waypoint' | 'alternate' | 'side-trip';
}

/** The waypoint fields read here (structural, so any platform's shape fits). */
export interface DecisionWaypoint extends LatLon {
  name: string;
  type: string;
  totalDistance?: number;
}

/** The variant fields read here. */
export interface DecisionVariant {
  name: string;
  type?: string;
  startDistance?: number;
  parent?: unknown;
}

/**
 * The first decision point strictly ahead of `currentKm`, or null.
 *
 * @param points The main route's track (km ladder) the variant junctions are
 *   placed on — the same direction-applied track `currentKm` is measured along.
 */
export function nextDecisionPoint(
  currentKm: number,
  waypoints: readonly DecisionWaypoint[],
  variants: { alternates?: readonly DecisionVariant[]; sideTrips?: readonly DecisionVariant[] },
  points: readonly KmPoint[]
): DecisionPoint | null {
  let best: DecisionPoint | null = null;
  const consider = (candidate: DecisionPoint) => {
    if (candidate.km <= currentKm) return;
    if (!best || candidate.km < best.km) best = candidate;
  };

  for (const wp of waypoints) {
    const kind = decisionPointKind(wp.type);
    if (!kind || wp.totalDistance == null) continue;
    consider({ kind, name: wp.name, km: wp.totalDistance, lat: wp.lat, lon: wp.lon, source: 'waypoint' });
  }

  const addVariants = (list: readonly DecisionVariant[] | undefined, source: 'alternate' | 'side-trip') => {
    for (const v of list ?? []) {
      // A terminus is an alternative trail end, not a branch to choose mid-walk.
      if (v.type === 'terminus' || v.parent != null || v.startDistance == null) continue;
      if (v.startDistance <= currentKm) continue;
      const at = pointAtKm(points, v.startDistance);
      if (!at) continue;
      consider({ kind: 'junction', name: v.name, km: v.startDistance, ...at, source });
    }
  };
  addVariants(variants.alternates, 'alternate');
  addVariants(variants.sideTrips, 'side-trip');

  return best;
}
