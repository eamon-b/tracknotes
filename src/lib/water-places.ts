/**
 * A hut, its campsite and the tap marked beside them are one place, and one
 * rule says when that place's water is doubtful: here, for the planner
 * (`water-carry-calculator`) and for the build, which puts the answer on the
 * hut (`recordedWater.doubtBeside`) so that every list and screen has it.
 *
 * Platform-neutral: no DOM, no React.
 */

import { placeWalk } from './day-calculator';
import { haversineDistance } from './distance';
import {
  isWaterPlace,
  recordedWaterAt,
  waterDoubt,
  waterDoubts,
  type RecordedWater,
  type WaterPlace,
  type WaterQuote,
} from './recorded-water';
import type { WaypointAccess } from './types';
import { isWaterWaypoint } from './waypoint-taxonomy';

/** A hut or camp and what is recorded within this of it, along the route and off it, are one place. */
const SAME_PLACE_KM = 0.25;

/** The waypoint fields read here. */
export type WaterPlaceWaypoint = WaterPlace & WaypointAccess & { totalDistance?: number; lat?: number; lon?: number };

export interface WaterPlacePoint<T> {
  wp: T;
  km: number;
  /** The walk in from the route, one way. */
  reach: number;
  /** What a hut's or camp's own record says; null for a water waypoint. */
  recorded: RecordedWater | null;
  /** The doubt this waypoint's own record casts. */
  doubt: WaterQuote | null;
}

export interface WaterPlaceGroup<T> {
  /** By km, the nearest the route first at one km. */
  points: WaterPlacePoint<T>[];
  /** The water waypoints among them. */
  taps: WaterPlacePoint<T>[];
  /** The words that make the place doubtful; empty when it is not. */
  doubts: WaterQuote[];
  /** Those of them said of the water waypoints, each naming the one it was said of. */
  doubtBeside: WaterQuote[];
}

/** Each text once, as said of the first. */
function distinct(quotes: WaterQuote[]): WaterQuote[] {
  return quotes.filter((d, i) => quotes.findIndex(other => other.text === d.text) === i);
}

/** Along the route and off it; in a straight line for a place off the route that has no km on it. */
function kmBetween(a: WaterPlacePoint<WaterPlaceWaypoint>, b: WaterPlacePoint<WaterPlaceWaypoint>): number {
  const [p, q] = [a.wp, b.wp];
  const onRoute = p.totalDistance != null && q.totalDistance != null;
  if (!onRoute && p.lat != null && p.lon != null && q.lat != null && q.lon != null) {
    return haversineDistance(p.lat, p.lon, q.lat, q.lon) / 1000;
  }
  return Math.abs(a.km - b.km) + Math.abs(a.reach - b.reach);
}

/**
 * The places with water recorded in one list of waypoints.
 *
 * A place is doubtful when every drinkable water waypoint there is, and a hut's
 * or camp's own record is asked only where there is none: the waypoint is about
 * the water, and the hut's may say no more than "tank".
 */
export function waterPlaces<T extends WaterPlaceWaypoint>(waypoints: readonly T[]): WaterPlaceGroup<T>[] {
  const points = waypoints
    .filter(isWaterPlace)
    .map((wp): WaterPlacePoint<T> => {
      const recorded = isWaterWaypoint(wp.type) ? null : recordedWaterAt(wp);
      return { wp, km: wp.totalDistance ?? 0, reach: placeWalk(wp)?.km ?? 0, recorded, doubt: waterDoubt(wp) };
    })
    // At one km, the source nearest the route first: it is the one to use.
    .sort((a, b) => a.km - b.km || a.reach - b.reach);

  const placeOf = new Map<WaterPlacePoint<T>, WaterPlacePoint<T>[]>();
  for (const camp of points) {
    if (!camp.recorded || placeOf.has(camp)) continue;
    const place = points.filter(p => p === camp || (!placeOf.has(p) && kmBetween(p, camp) <= SAME_PLACE_KM));
    for (const p of place) placeOf.set(p, place);
  }

  return [...new Set(points.map(p => placeOf.get(p) ?? [p]))].map(place => {
    const taps = place.filter(p => !p.recorded);
    // With the tap outside this list (a plan for part of the trail), what the build read beside the hut stands.
    const quotes = ({ wp, doubt }: WaterPlacePoint<T>) => (taps.length === 0 ? waterDoubts(wp) : doubt ? [doubt] : []);
    const doubtful = (taps.length > 0 ? taps : place).every(p => quotes(p).length > 0);
    const beside =
      taps.length === 0
        ? place.flatMap(p => p.recorded?.doubtBeside ?? [])
        : taps.flatMap(({ doubt, wp }) => (doubt ? [{ from: wp.name ?? undefined, ...doubt }] : []));
    return {
      points: place,
      taps,
      doubts: doubtful ? distinct(place.flatMap(quotes)) : [],
      doubtBeside: doubtful ? distinct(beside) : [],
    };
  });
}

/**
 * Put the doubt of the water beside them on the huts and camps of a finished
 * list whose own record has none (`recordedWater.doubtBeside`). Returns how many.
 */
export function markDoubtBeside(waypoints: readonly WaterPlaceWaypoint[]): number {
  let marked = 0;
  for (const { points, doubtBeside } of waterPlaces(waypoints)) {
    if (doubtBeside.length === 0) continue;
    for (const { wp, recorded, doubt } of points) {
      if (!recorded || doubt) continue;
      wp.recordedWater = { ...recorded, doubtBeside };
      marked++;
    }
  }
  return marked;
}
