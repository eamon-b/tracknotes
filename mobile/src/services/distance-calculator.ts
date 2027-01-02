/**
 * Trail distances, elevation change, and Naismith ETA from a current km
 * position to the upcoming waypoints of each important type (next water, camp,
 * town/resupply, shelter).
 *
 * Ported from the old app and adapted to Tracknotes' waypoint shape: parameter
 * types are structural (`DistanceWaypoint`, `ElevationPoint`) so the bundled
 * trail JSON's waypoints and track points are accepted without conversion.
 *
 * Direction-awareness is inherited for free: the guide feeds already
 * direction-applied waypoints (mirrored `totalDistance`) and a track whose
 * `dist` runs in the travelled direction, so "upcoming" (`totalDistance >
 * currentKm`) always means ahead of the hiker.
 */

import {
  calculateElevationBetween,
  NO_BREAK_STARTS,
  type ElevationPoint,
} from '@lib/track-geometry';
import { estimateHikingTime } from '@lib/day-calculator';
import { isWaterPlace, type RecordedWater, type WaterPointRecord } from '@lib/recorded-water';

/** Minimal waypoint shape needed to rank the next-of-type cards. */
export interface DistanceWaypoint {
  id?: string;
  name: string;
  type: string;
  recordedWater?: RecordedWater;
  waterRecord?: WaterPointRecord;
  /** The walk in to a place off the route, in km. */
  offTrailKm?: number;
  /** Cumulative distance along the trail in km. */
  totalDistance?: number;
}

export interface WaypointDistance<W extends DistanceWaypoint = DistanceWaypoint> {
  waypoint: W;
  /** Trail distance from the current position in km. */
  trailDistanceKm: number;
  /** Elevation gain to this waypoint in metres. */
  elevationGain: number;
  /** Elevation loss to this waypoint in metres. */
  elevationLoss: number;
  /**
   * Naismith walking time from the current position, in minutes
   * (distance / baseKmh + ascent / 600 m/h + Tranter descent correction).
   * `baseKmh` is the per-trail pace preference (Slow 3 / Average 4 / Fast 5);
   * the caller passes it, the calculator never assumes one.
   */
  etaMinutes: number;
}

/**
 * Format an ETA in minutes: "~50 min" under an hour, "~2 h 10 min" above.
 * Sub-5-minute answers all read "~5 min" — GPS and pace noise make anything
 * finer a lie.
 */
export function formatEtaMinutes(minutes: number): string {
  const rounded = Math.max(5, Math.round(minutes / 5) * 5);
  if (rounded < 60) return `~${rounded} min`;
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return m > 0 ? `~${h} h ${m} min` : `~${h} h`;
}

export interface NextWaypointsByType<W extends DistanceWaypoint = DistanceWaypoint> {
  campsite?: WaypointDistance<W>;
  water?: WaypointDistance<W>;
  town?: WaypointDistance<W>;
  shelter?: WaypointDistance<W>;
}

/**
 * Trail distances and elevation changes from `currentKm` to every waypoint
 * ahead, ordered as supplied (callers pass distance-sorted waypoints).
 *
 * `breakStarts` are the route breaks in `trackPoints`
 * (`routeBreakStarts(breaks, 'points')`): the climb across a ferry is not
 * walked, so it does not count towards the ETA.
 */
export function calculateDistancesToWaypoints<W extends DistanceWaypoint>(
  currentKm: number,
  waypoints: readonly W[],
  trackPoints: readonly ElevationPoint[],
  baseKmh: number,
  breakStarts: ReadonlySet<number> = NO_BREAK_STARTS,
): WaypointDistance<W>[] {
  const upcoming = waypoints.filter((wp) => (wp.totalDistance ?? 0) > currentKm);

  return upcoming.map((wp) => {
    const trip = tripAlongTrail(
      currentKm,
      wp.totalDistance ?? 0,
      trackPoints,
      baseKmh,
      breakStarts,
    );
    return {
      waypoint: wp,
      trailDistanceKm: trip.distanceKm,
      elevationGain: trip.ascentM,
      elevationLoss: trip.descentM,
      etaMinutes: trip.etaMinutes,
    };
  });
}

/** What it takes to walk the trail from one km to another. */
export interface TrailTrip {
  /** Ahead in the travelled direction, or back the way the hiker came. */
  direction: 'ahead' | 'behind';
  /** Trail distance in km (never negative). */
  distanceKm: number;
  /** Metres climbed, in the direction actually walked. */
  ascentM: number;
  /** Metres descended, in the direction actually walked. */
  descentM: number;
  /** Naismith walking time in minutes at `baseKmh`. */
  etaMinutes: number;
}

/**
 * Distance, climb and Naismith time along the trail from `fromKm` to `toKm`,
 * both on the guide's direction-applied scale. The one home of this maths: the
 * distance strip's chips and the detail screens' trip cards both come here.
 *
 * Walking back to a km behind you climbs what the forward stretch descends, so
 * for `toKm < fromKm` ascent and descent are swapped.
 *
 * `breakStarts` are the route breaks in `trackPoints`
 * (`routeBreakStarts(breaks, 'points')`), so a ferry is never climbed.
 */
export function tripAlongTrail(
  fromKm: number,
  toKm: number,
  trackPoints: readonly ElevationPoint[],
  baseKmh: number,
  breakStarts: ReadonlySet<number> = NO_BREAK_STARTS,
): TrailTrip {
  const ahead = toKm >= fromKm;
  const distanceKm = Math.abs(toKm - fromKm);
  const { gain, loss } = calculateElevationBetween(
    fromKm,
    toKm,
    trackPoints as ElevationPoint[],
    breakStarts,
  );
  const ascentM = ahead ? gain : loss;
  const descentM = ahead ? loss : gain;
  return {
    direction: ahead ? 'ahead' : 'behind',
    distanceKm,
    ascentM,
    descentM,
    etaMinutes: estimateHikingTime(distanceKm, ascentM, descentM, baseKmh) * 60,
  };
}

/**
 * Waypoint `type` → the next-of-type bucket it feeds.
 *
 * Turn-offs are listed one by one, not derived by stripping `-access`, and only
 * the ones `RESUPPLY_TYPES` counts: the turn-off to a town is where your food
 * has to reach, so it is the next town. A hut or campsite turn-off is not the
 * next shelter or camp — the bed is down a side track, and the plan screen
 * will not end a day there either (`overnightWaypoints`). And a future
 * `water-access` must not read as the next water: the water is off the route,
 * and over-promising water is the dangerous direction to be wrong in.
 *
 * A `teahouse` feeds three buckets at once — on a teahouse trek the lodge is
 * the night's shelter, the next meal and the next water — while its turn-off,
 * like every other, is only the next town.
 *
 * A hut or campsite with water recorded at it (`@lib/recorded-water`) feeds the
 * water bucket as well as its own; the chip says it is the record's.
 */
type NextWaypointKey = keyof NextWaypointsByType;
const TYPE_MAPPING: Record<string, NextWaypointKey | readonly NextWaypointKey[]> = {
  campsite: 'campsite',
  camp: 'campsite',
  campground: 'campsite',
  water: 'water',
  'water-tank': 'water',
  spring: 'water',
  creek: 'water',
  town: 'town',
  food: 'town',
  resupply: 'town',
  'town-access': 'town',
  'food-access': 'town',
  'resupply-access': 'town',
  shelter: 'shelter',
  hut: 'shelter',
  teahouse: ['shelter', 'town', 'water'],
  'teahouse-access': 'town',
};

/**
 * The next waypoint of each important type. Accepts pre-computed distances to
 * avoid recalculating when the caller already has them.
 *
 * `plannedIds` narrows the `town` slot to the hiker's own resupply plan: with a
 * plan, the next town is the next *planned* one, and there being none ahead is
 * an answer, not a reason to fall back to an unplanned town. Omit it (no plan
 * made) and the slot behaves as it always did. It never touches the other three
 * slots — water, camp and shelter are not resupply.
 */
export function getNextWaypointsByType<W extends DistanceWaypoint>(
  currentKm: number,
  waypoints: readonly W[],
  trackPoints: readonly ElevationPoint[],
  precomputedDistances: WaypointDistance<W>[] | undefined,
  baseKmh: number,
  breakStarts: ReadonlySet<number> = NO_BREAK_STARTS,
  plannedIds?: ReadonlySet<string>,
): NextWaypointsByType<W> {
  const distances =
    precomputedDistances ??
    calculateDistancesToWaypoints(currentKm, waypoints, trackPoints, baseKmh, breakStarts);

  const result: NextWaypointsByType<W> = {};
  for (const wd of distances) {
    // Own keys only: a type comes from user GPX, and `<type>constructor</type>`
    // must not index the prototype.
    const mapped = Object.prototype.hasOwnProperty.call(TYPE_MAPPING, wd.waypoint.type)
      ? TYPE_MAPPING[wd.waypoint.type]
      : [];
    const own: readonly NextWaypointKey[] = typeof mapped === 'string' ? [mapped] : mapped;
    // Water by its record, which may be a hut's own or say a tap is not drinkable.
    const keys = [
      ...own.filter((key) => key !== 'water'),
      ...(isWaterPlace(wd.waypoint) ? ['water' as const] : []),
    ];
    for (const key of keys) {
      if (result[key]) continue;
      if (key === 'town' && plannedIds && !(wd.waypoint.id && plannedIds.has(wd.waypoint.id))) {
        continue;
      }
      result[key] = wd;
    }
  }
  return result;
}
