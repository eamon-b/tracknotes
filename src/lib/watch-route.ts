/**
 * The format-neutral core of the watch export (spec: `plans/watch-export.md`).
 *
 * From a Tracknotes trail (already oriented in the hiker's direction, with the
 * plan's alternates spliced in — exactly what `planToGpx` is handed) and a km
 * range, to the pieces every watch format needs:
 *
 * 1. {@link sliceRoute} — the route between two km as one stretch per side of
 *    each route break, with exact endpoints interpolated at the km boundaries.
 * 2. {@link simplifyToBudget} — a hard maximum point count, with the error the
 *    simplification introduced; {@link findLongSegments} for the opposite
 *    problem (a sparse source track), which is reported and never "fixed".
 * 3. {@link chooseCoursePoints} / {@link snapCoursePoints} — the waypoints in
 *    range as course points on kept track points, with the type mapping
 *    ({@link WAYPOINT_SYMBOLS}) for FIT, Suunto GPX and generic GPX.
 * 4. {@link shortenName} / {@link courseName} — names that fit a watch.
 *
 * {@link buildWatchRoute} runs the four in order. The writers (`fit-course`,
 * `watch-gpx`) only serialise what it returns; `watch-export` is the entry
 * point the web and the phone call.
 *
 * This module never reverses, splices or reads a stored km: every km it takes
 * or returns is the active direction's km along the route as planned. POIs
 * and off-trail waypoints are never read (they are never course points).
 *
 * RN-safe: no DOM, no Node, no `crypto`, no `TextEncoder`.
 */

import { undrinkableNote, type WaterPointRecord } from './recorded-water';
import { END_NAME_KM } from './day-calculator';
import { haversineDistance } from './distance';
import type { CoursePointType } from './fit-course';
import { douglasPeuckerIndices, perpendicularDistance } from './gpx-optimizer';
import { KM_EPSILON, stopsToActive, type PlanDirection } from './plan-direction';
import { routeBreakStarts, sliceAcrossRouteBreaks } from './route-breaks';
import {
  baseWaypointType,
  waypointTypeLabel,
  isAccessWaypoint,
  isResupplyWaypoint,
  isWaterWaypoint,
  type WaypointType,
} from './waypoint-taxonomy';

// ---------------------------------------------------------------------------
// Input shapes (the parts of a built trail this reads)
// ---------------------------------------------------------------------------

export interface WatchTrackPoint {
  lat: number;
  lon: number;
  /** Metres; absent or non-finite is "unknown". */
  ele?: number | null;
  /** Cumulative route km, in the active direction. */
  dist: number;
  /** The running climb, when the track carries it (imports, the phone's thinned tracks); read only for a file's header figures. */
  cumAscent?: number;
  cumDescent?: number;
}

/**
 * A waypoint as the platforms hold one: every field of a built trail's
 * waypoint is optional in their types, so it is here too, and this module does
 * the tidying ({@link placedWaypoints}) so the web and the phone do not each
 * write their own.
 */
export interface WatchWaypoint {
  /** The reviewed reading of a water waypoint (`recorded-water.ts`): one not drinkable is no water on a watch either. */
  waterRecord?: WaterPointRecord;
  id?: string;
  /** Absent or empty: the course point is named by its type's label ("Water tank"). */
  name?: string | null;
  /** Absent or empty: `waypoint`, the unclassified type. */
  type?: string | null;
  /** The place itself, which may be off the line. Without a position the waypoint is left out. */
  lat?: number | null;
  lon?: number | null;
  /** Route km where the route passes it. Without one the waypoint is left out. */
  totalDistance?: number | null;
  /** Index into `track.points` of that place on the route. */
  trackIndex?: number;
  /** The walk from the route to the place, km, when the trail data gives one. Only ever reported. */
  offTrailKm?: number;
}

export interface WatchTrail {
  config: { name: string; shortName?: string };
  track: {
    points: readonly WatchTrackPoint[];
    totalDistance: number;
    breaks?: readonly { index: number; displayIndex?: number }[];
    totalAscent?: number;
    totalDescent?: number;
  };
  /** On-route waypoints only. `offTrailWaypoints` and `pois` are deliberately not part of this shape. */
  waypoints?: readonly WatchWaypoint[];
}

// ---------------------------------------------------------------------------
// 1. Slicing
// ---------------------------------------------------------------------------

/** A point of a slice. `src` is its index in `trail.track.points`, or -1 for an interpolated endpoint. */
export interface SlicePoint extends WatchTrackPoint {
  src: number;
}

export interface RouteSlice {
  /** The range actually cut, clamped to the route. */
  fromKm: number;
  toKm: number;
  /** One per walkable stretch, in order; each has at least two points. */
  stretches: SlicePoint[][];
  pointCount: number;
}

/** Closer than this to an existing point, a km boundary uses that point instead of a new one (1 m). */
const ENDPOINT_EPSILON_KM = 0.001;

/**
 * A range boundary within this far of a route break (10 m) is at the break.
 *
 * This is the rounding of the data, not a judgement about the walk: a waypoint's
 * km and a plan stop's km are stored to 10 m (`KM_EPSILON`, what "the same km"
 * means everywhere a plan is read), while the track's own km at the landing is
 * not, so "the day ends at the ferry landing" arrives here as a km a few metres
 * to one side of it. Taken literally, that leaves a second stretch a few metres
 * long on the far shore, which would become a file of its own. The phone's
 * thinned tracks round `dist` to 0.1 km, where the same thing happens at 0 m.
 */
const BREAK_EDGE_TOLERANCE_KM = KM_EPSILON;

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function interpolate(a: WatchTrackPoint, b: WatchTrackPoint, km: number): SlicePoint {
  const span = b.dist - a.dist;
  const t = span > 0 ? (km - a.dist) / span : 0;
  const point: SlicePoint = {
    lat: a.lat + (b.lat - a.lat) * t,
    lon: a.lon + (b.lon - a.lon) * t,
    dist: km,
    src: -1,
  };
  if (finite(a.ele) && finite(b.ele)) point.ele = a.ele + (b.ele - a.ele) * t;
  return point;
}

/**
 * The route between two route km, as stretches.
 *
 * A route break inside the range ends one stretch and starts the next; the two
 * are never joined. Where a boundary falls between two track points, a point
 * is interpolated on the straight line between them (position, elevation and
 * km), so a day starts and ends exactly where the plan says and consecutive
 * days share an endpoint. A boundary that falls in the unwalked step across a
 * break is moved to the break's near edge instead: nothing is interpolated
 * across water. A boundary within 10 m of a break is at the landing on the
 * range's own side, and a stub that short at either end of a range cut by a
 * break is dropped, so a day that ends at a ferry is one stretch, not two.
 */
export function sliceRoute(trail: WatchTrail, fromKm: number, toKm: number): RouteSlice {
  const points = trail.track.points;
  const empty = (): RouteSlice => ({ fromKm, toKm, stretches: [], pointCount: 0 });
  if (points.length < 2 || !finite(fromKm) || !finite(toKm)) return empty();

  const first = points[0].dist;
  const last = points[points.length - 1].dist;
  const a = Math.max(first, Math.min(fromKm, toKm));
  const b = Math.min(last, Math.max(fromKm, toKm));
  if (!(b > a)) return empty();

  const breakStarts = trackBreakStarts(trail);

  // lo: first point at or after `a` (within epsilon). hi: last point at or before `b`.
  let lo = lowerBound(points, a - ENDPOINT_EPSILON_KM);
  let hi = lowerBound(points, b + ENDPOINT_EPSILON_KM) - 1;

  // A boundary at a route break is at the landing on its own side: the range starts on the
  // point where the route resumes and ends on the point where it stops, with nothing kept or
  // interpolated on the far shore.
  let startAtBreak = false;
  let endAtBreak = false;
  for (const start of breakStarts) {
    if (start >= points.length) continue;
    if (Math.abs(a - points[start].dist) <= BREAK_EDGE_TOLERANCE_KM) {
      lo = start;
      startAtBreak = true;
    }
    if (Math.abs(b - points[start - 1].dist) <= BREAK_EDGE_TOLERANCE_KM) {
      hi = start - 1;
      endAtBreak = true;
    }
  }

  let startPoint: SlicePoint | null = null;
  if (!startAtBreak && lo > 0 && points[lo].dist - a > ENDPOINT_EPSILON_KM && !breakStarts.has(lo)) {
    startPoint = interpolate(points[lo - 1], points[lo], a);
  }
  let endPoint: SlicePoint | null = null;
  if (!endAtBreak && hi < points.length - 1 && b - points[hi].dist > ENDPOINT_EPSILON_KM && !breakStarts.has(hi + 1)) {
    endPoint = interpolate(points[hi], points[hi + 1], b);
  }

  let stretches: SlicePoint[][] = [];
  if (lo <= hi) {
    const tagged: SlicePoint[] = [];
    for (let i = lo; i <= hi; i++) {
      const p = points[i];
      const point: SlicePoint = { lat: p.lat, lon: p.lon, dist: p.dist, src: i };
      if (finite(p.ele)) point.ele = p.ele;
      tagged.push(point);
    }
    const shifted = new Set<number>();
    for (const start of breakStarts) if (start > lo && start <= hi) shifted.add(start - lo);
    stretches = sliceAcrossRouteBreaks(tagged, 0, tagged.length - 1, shifted);
    if (startPoint) stretches[0].unshift(startPoint);
    if (endPoint) stretches[stretches.length - 1].push(endPoint);
  } else if (startPoint && endPoint) {
    // Both boundaries inside one step of the track.
    stretches = [[startPoint, endPoint]];
  }

  stretches = stretches.filter(stretch => stretch.length >= 2);
  // What is left of a stub at either end of a range cut by a break (several points sharing the
  // break's km on a thinned track, say) is not a stretch anyone walks: it is dropped, never a file.
  const span = (stretch: SlicePoint[]): number => stretch[stretch.length - 1].dist - stretch[0].dist;
  while (stretches.length > 1 && span(stretches[0]) <= BREAK_EDGE_TOLERANCE_KM) stretches.shift();
  while (stretches.length > 1 && span(stretches[stretches.length - 1]) <= BREAK_EDGE_TOLERANCE_KM) stretches.pop();
  if (stretches.length === 0) return empty();
  const firstStretch = stretches[0];
  const lastStretch = stretches[stretches.length - 1];
  return {
    fromKm: firstStretch[0].dist,
    toKm: lastStretch[lastStretch.length - 1].dist,
    stretches,
    pointCount: stretches.reduce((sum, stretch) => sum + stretch.length, 0),
  };
}

/** A waypoint with everything a course point needs: a position, a km, a lower-cased type and a name. */
export interface PlacedWaypoint extends WatchWaypoint {
  name: string;
  type: string;
  lat: number;
  lon: number;
  totalDistance: number;
}

/**
 * The trail's waypoints that can be course points, tidied: one with no usable
 * position or km is left out (there is nowhere to put it), a missing type is
 * `waypoint` (so the checklist's "unclassified" row covers it), the type is
 * trimmed and lower-cased, and a missing name is the type's label. Water
 * recorded as not drinkable is an unclassified point named "Not drinkable".
 */
export function placedWaypoints(trail: WatchTrail): PlacedWaypoint[] {
  const out: PlacedWaypoint[] = [];
  for (const wp of trail.waypoints ?? []) {
    if (!wp || !finite(wp.lat) || !finite(wp.lon) || !finite(wp.totalDistance)) continue;
    const type = (typeof wp.type === 'string' ? wp.type.trim().toLowerCase() : '') || 'waypoint';
    const name = (typeof wp.name === 'string' ? wp.name.replace(/\s+/g, ' ').trim() : '') || waypointTypeLabel(type);
    // On a watch the name and symbol are all there is, so neither may say water.
    if (undrinkableNote(wp) !== null) {
      out.push({
        ...wp,
        name: `Not drinkable: ${name}`,
        type: 'waypoint',
        lat: wp.lat,
        lon: wp.lon,
        totalDistance: wp.totalDistance,
      });
      continue;
    }
    out.push({ ...wp, name, type, lat: wp.lat, lon: wp.lon, totalDistance: wp.totalDistance });
  }
  return out;
}

/** The indices into `track.points` of the first point after each route break. */
export function trackBreakStarts(trail: WatchTrail): ReadonlySet<number> {
  return routeBreakStarts(
    (trail.track.breaks ?? []).map(b => ({ index: b.index, displayIndex: b.displayIndex ?? b.index })),
    'points'
  );
}

/** First index whose `dist` is >= km (points.length if none). */
function lowerBound(points: readonly { dist: number }[], km: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].dist < km) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** A km range. */
export interface KmRange {
  fromKm: number;
  toKm: number;
}

/** The range one or several consecutive plan days cover (`computePlanDays` output: active route km). */
export function rangeOfDays(days: readonly { startKm: number; endKm: number }[]): KmRange | null {
  if (days.length === 0) return null;
  return { fromKm: days[0].startKm, toKm: days[days.length - 1].endKm };
}

/**
 * The range one resupply leg covers, or several consecutive ones
 * (`computeResupplyLegs` output: active route km, turn-off to turn-off), with
 * the names of the stops at its two ends. The walk off the route to a stop is
 * not part of it: the course runs between the turn-offs.
 */
export function rangeOfResupplyLegs(
  legs: readonly { fromKm: number; toKm: number; fromName?: string; toName?: string }[]
): (KmRange & { fromName?: string; toName?: string }) | null {
  if (legs.length === 0) return null;
  const first = legs[0];
  const last = legs[legs.length - 1];
  return {
    fromKm: first.fromKm,
    toKm: last.toKm,
    ...(first.fromName ? { fromName: first.fromName } : {}),
    ...(last.toName ? { toName: last.toName } : {}),
  };
}

/** The range between two waypoints of the trail, by id, in walking order. Null when either is missing. */
export function rangeBetweenWaypoints(trail: WatchTrail, idA: string, idB: string): KmRange | null {
  const waypoints = placedWaypoints(trail);
  const a = waypoints.find(wp => wp.id === idA);
  const b = waypoints.find(wp => wp.id === idB);
  if (!a || !b) return null;
  const kmA = waypointKm(trail, a);
  const kmB = waypointKm(trail, b);
  return { fromKm: Math.min(kmA, kmB), toKm: Math.max(kmA, kmB) };
}

/**
 * A waypoint's `trackIndex`, when it names a point of *this* track: the
 * waypoint's km must lie within the two steps either side of that point (a
 * place attached at a junction sits at the nearer end of its segment, so the
 * two need not be equal). The phone's thinned trails keep the full track's
 * indices, which point somewhere else entirely on the thinned array; such an
 * index is ignored and the waypoint is placed by its km.
 */
function trustedTrackIndex(trail: WatchTrail, wp: PlacedWaypoint): number | undefined {
  const points = trail.track.points;
  const i = wp.trackIndex;
  if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= points.length) return undefined;
  const lo = points[Math.max(0, i - 1)].dist - KM_EPSILON;
  const hi = points[Math.min(points.length - 1, i + 1)].dist + KM_EPSILON;
  return wp.totalDistance >= lo && wp.totalDistance <= hi ? i : undefined;
}

/** Where the route passes a waypoint: its track point's km when it has one, else its stated km. */
function waypointKm(trail: WatchTrail, wp: PlacedWaypoint): number {
  const i = trustedTrackIndex(trail, wp);
  return i === undefined ? wp.totalDistance : trail.track.points[i].dist;
}

// ---------------------------------------------------------------------------
// 2. Budgeted simplification
// ---------------------------------------------------------------------------

export interface SimplifyOptions {
  /**
   * The most points the result may hold, over all the stretches given. Hard:
   * the result never exceeds it. To budget each stretch on its own (one file
   * per stretch), call once per stretch.
   */
  maxPoints: number;
  /**
   * Per stretch, indices (into that stretch) that should survive: the points
   * course points sit on. Honoured while the budget allows; see `droppedMustKeep`.
   */
  mustKeep?: readonly (ReadonlySet<number> | undefined)[];
  /**
   * Simplify at least this much even when the budget does not require it
   * (metres). 0 or absent leaves a track that already fits untouched.
   */
  minToleranceM?: number;
}

export interface SimplifyResult<P> {
  stretches: P[][];
  /** Per stretch, the indices of the kept points in the input stretch, ascending. */
  keptIndices: number[][];
  inputPoints: number;
  outputPoints: number;
  /** The Douglas-Peucker tolerance used (m); 0 when nothing was dropped. */
  toleranceM: number;
  /**
   * The farthest any dropped point lies from the simplified line (m), measured
   * here rather than assumed from the tolerance: "accurate to within N m".
   * It says nothing about how accurate the source was.
   */
  maxErrorM: number;
  /** `mustKeep` points given up because they alone exceeded the budget. */
  droppedMustKeep: number;
}

/** Douglas-Peucker on one stretch with pinned indices: each run between two pins is simplified on its own. */
function simplifyPinned<P extends { lat: number; lon: number }>(
  stretch: readonly P[],
  pins: readonly number[],
  toleranceM: number
): number[] {
  const kept: number[] = [pins[0]];
  for (let k = 1; k < pins.length; k++) {
    const a = pins[k - 1];
    const b = pins[k];
    if (b - a > 1 && Number.isFinite(toleranceM)) {
      const run = douglasPeuckerIndices(stretch.slice(a, b + 1) as P[], toleranceM);
      for (let j = 1; j < run.length - 1; j++) kept.push(a + run[j]);
    }
    kept.push(b);
  }
  return kept;
}

function errorOf<P extends { lat: number; lon: number }>(stretch: readonly P[], kept: readonly number[]): number {
  let max = 0;
  for (let k = 1; k < kept.length; k++) {
    const a = kept[k - 1];
    const b = kept[k];
    for (let i = a + 1; i < b; i++) {
      const d = perpendicularDistance(stretch[i], stretch[a], stretch[b]);
      if (d > max) max = d;
    }
  }
  return max;
}

/**
 * Simplify stretches to a hard point budget.
 *
 * One tolerance for all the stretches (so accuracy is uniform along the
 * route), found by bisection over `gpx-optimizer`'s `douglasPeuckerIndices`
 * (the one Douglas-Peucker; the error is measured with its own
 * `perpendicularDistance`). Douglas-Peucker's
 * count is not strictly monotone in the tolerance, so the search only ever
 * returns a tolerance whose count it has measured to fit, and the count is
 * checked once more at the end.
 *
 * Never adds a point: a stretch that is already under budget comes back as it
 * was (unless `minToleranceM` asks otherwise).
 *
 * @throws RangeError when the budget cannot hold two points per stretch.
 */
export function simplifyToBudget<P extends { lat: number; lon: number }>(
  stretches: readonly (readonly P[])[],
  options: SimplifyOptions
): SimplifyResult<P> {
  const maxPoints = Math.floor(options.maxPoints);
  const inputPoints = stretches.reduce((sum, stretch) => sum + stretch.length, 0);
  const endpoints = stretches.reduce((sum, stretch) => sum + Math.min(2, stretch.length), 0);
  if (!(maxPoints >= endpoints)) {
    throw new RangeError(
      `A budget of ${options.maxPoints} points cannot hold ${stretches.length} stretch(es): ${endpoints} endpoints are needed`
    );
  }

  // Pins: both ends of every stretch, then as many must-keeps as the budget has room for.
  const wanted: { stretch: number; index: number }[] = [];
  stretches.forEach((stretch, s) => {
    const set = options.mustKeep?.[s];
    if (!set) return;
    for (const index of [...set].sort((x, y) => x - y)) {
      if (Number.isInteger(index) && index > 0 && index < stretch.length - 1) wanted.push({ stretch: s, index });
    }
  });
  const room = maxPoints - endpoints;
  let pinned = wanted;
  if (wanted.length > room) {
    // Spread what fits evenly along the route rather than keeping only the first ones.
    pinned = [];
    for (let k = 0; k < room; k++) pinned.push(wanted[Math.floor(((k + 0.5) * wanted.length) / room)]);
  }
  const droppedMustKeep = wanted.length - pinned.length;
  const pins: number[][] = stretches.map(stretch => (stretch.length > 1 ? [0, stretch.length - 1] : [0]));
  for (const pin of pinned) pins[pin.stretch].push(pin.index);
  for (const list of pins) list.sort((x, y) => x - y);

  const run = (toleranceM: number): number[][] =>
    stretches.map((stretch, s) => simplifyPinned(stretch, pins[s], toleranceM));
  const count = (kept: number[][]): number => kept.reduce((sum, list) => sum + list.length, 0);
  const all = (): number[][] => stretches.map(stretch => stretch.map((_, i) => i));

  const floor = Math.max(0, options.minToleranceM ?? 0);
  let tolerance = floor;
  let kept = floor > 0 ? run(floor) : all();

  if (count(kept) > maxPoints) {
    let lo = floor; // known not to fit
    let hi = Math.max(1, floor * 2);
    let fit = run(hi);
    while (count(fit) > maxPoints && hi < 1e7) {
      lo = hi;
      hi *= 2;
      fit = run(hi);
    }
    if (count(fit) > maxPoints) {
      // Only the pins are left at an infinite tolerance, and they fit by construction.
      hi = Infinity;
      fit = run(Infinity);
    } else {
      // Bisect to 2% or 5 cm: the smallest tolerance measured to fit.
      for (let i = 0; i < 40 && hi - lo > Math.max(0.05, hi * 0.02); i++) {
        const mid = (lo + hi) / 2;
        const trial = run(mid);
        if (count(trial) <= maxPoints) {
          hi = mid;
          fit = trial;
        } else {
          lo = mid;
        }
      }
    }
    tolerance = hi;
    kept = fit;
  }

  const outputPoints = count(kept);
  if (outputPoints > maxPoints) {
    // Unreachable by construction; a hard limit is worth one more check.
    throw new Error(`simplifyToBudget kept ${outputPoints} points for a budget of ${maxPoints}`);
  }

  let maxErrorM = 0;
  stretches.forEach((stretch, s) => {
    if (kept[s].length < stretch.length) maxErrorM = Math.max(maxErrorM, errorOf(stretch, kept[s]));
  });

  return {
    stretches: stretches.map((stretch, s) => kept[s].map(i => stretch[i])),
    keptIndices: kept,
    inputPoints,
    outputPoints,
    toleranceM: outputPoints === inputPoints ? 0 : tolerance,
    maxErrorM,
    droppedMustKeep,
  };
}

/** A step of the source track long enough that the line between its ends is a guess. */
export interface LongSegment {
  stretch: number;
  /** Index (into the stretch) of the segment's first point. */
  index: number;
  fromKm: number;
  toKm: number;
  /** Straight-line length, metres. */
  lengthM: number;
}

/**
 * The steps of a (source, unsimplified) slice longer than `thresholdM`, and
 * the longest step of all.
 *
 * A sparse source (the CDT and Te Araroa have single steps of 1.7 to 10 km)
 * draws as a straight line on the watch, and the watch's off-course alarm
 * measures against that line. This reports it so the export screen can say so;
 * it never adds points, because there is no geometry to add.
 *
 * Run it on the slice, not on the simplified result: a long segment *after*
 * simplification is within `maxErrorM` of the source and is not a problem.
 */
export function findLongSegments(
  stretches: readonly (readonly WatchTrackPoint[])[],
  thresholdM: number
): { longestM: number; segments: LongSegment[] } {
  let longestM = 0;
  const segments: LongSegment[] = [];
  stretches.forEach((stretch, s) => {
    for (let i = 1; i < stretch.length; i++) {
      const a = stretch[i - 1];
      const b = stretch[i];
      const lengthM = haversineDistance(a.lat, a.lon, b.lat, b.lon);
      if (lengthM > longestM) longestM = lengthM;
      if (lengthM > thresholdM) segments.push({ stretch: s, index: i - 1, fromKm: a.dist, toKm: b.dist, lengthM });
    }
  });
  return { longestM, segments };
}

// ---------------------------------------------------------------------------
// 3. Waypoints to course points
// ---------------------------------------------------------------------------

/** The `<type>` values Suunto's route import recognises (apizone.suunto.com/route-description), turns left out. */
export const SUUNTO_WAYPOINT_TYPES = [
  'Aid_station',
  'Avalanche',
  'Beach',
  'Bedding',
  'Begin',
  'Big_fish',
  'Biggame',
  'Bird',
  'Building',
  'Cafe',
  'Camp',
  'Campfire',
  'Camping',
  'Car',
  'Cave',
  'Cliff',
  'Coast',
  'Coral_reef',
  'Crossroads',
  'Danger',
  'Emergency',
  'End',
  'Fish',
  'Fishing_spot',
  'Food',
  'Forest',
  'Geocache',
  'Hill',
  'Home',
  'Hostel',
  'Hotel',
  'Info',
  'Kelp_forest',
  'Lagoon',
  'Lake',
  'Lodging',
  'Marine_mammals',
  'Marine_reserve',
  'Meadow',
  'Mountain',
  'Mushrooms',
  'Parking',
  'Peak',
  'Prints',
  'Restaurant',
  'River',
  'Road',
  'Rock',
  'Rub',
  'Scrape',
  'Shot',
  'Sight',
  'Smallgame',
  'Stand',
  'Trail',
  'Trailcam',
  'Valley',
  'Water',
  'Water_point',
  'Waterfall',
  'Waypoint',
  'Wreck',
] as const;
export type SuuntoWaypointType = (typeof SUUNTO_WAYPOINT_TYPES)[number];

export interface CoursePointSymbols {
  /** FIT `course_point` type, current profile (a key of `fit-course`'s `COURSE_POINT_TYPE`). */
  fit: CoursePointType;
  /** The nearest type from the profile's original set (0-25), for old firmware: always `legacyCoursePointType(fit)`. */
  fitLegacy: CoursePointType;
  /** Suunto GPX `<type>`. */
  suunto: SuuntoWaypointType;
  /** Generic GPX `<sym>`: a Garmin symbol name, which most other readers ignore or understand. */
  gpxSym: string;
}

/**
 * What a turn-off is on a watch: a place on the route where you leave it.
 * It never takes the served place's symbol: the water, hut or shop is
 * somewhere else, and a water symbol on the route is a claim of water there.
 */
export const TURN_OFF_SYMBOLS: CoursePointSymbols = {
  fit: 'generic',
  fitLegacy: 'generic',
  suunto: 'Crossroads',
  gpxSym: 'Flag, Blue',
};

export const UNKNOWN_SYMBOLS: CoursePointSymbols = {
  fit: 'generic',
  fitLegacy: 'generic',
  suunto: 'Waypoint',
  gpxSym: 'Waypoint',
};

/** The roles a plan gives a place, which have symbols of their own when no waypoint supplies one. */
export type PlanStopRole = 'night-stop' | 'resupply';

/**
 * The mapping table, and the only one: one row per Tracknotes waypoint type,
 * plus the two plan roles, with a column per format (FIT, FIT for old
 * firmware, Suunto's GPX `<type>`, Garmin's GPX `<sym>`). The `Record` over `WaypointType` makes a new type a compile error
 * here until it has a row. Read it through {@link symbolsForWaypointType}.
 */
export const WAYPOINT_SYMBOLS: Record<WaypointType | PlanStopRole, CoursePointSymbols> = {
  campsite: { fit: 'campsite', fitLegacy: 'generic', suunto: 'Camping', gpxSym: 'Campground' },
  hut: { fit: 'shelter', fitLegacy: 'generic', suunto: 'Lodging', gpxSym: 'Lodge' },
  water: { fit: 'water', fitLegacy: 'water', suunto: 'Water_point', gpxSym: 'Drinking Water' },
  'water-tank': { fit: 'water', fitLegacy: 'water', suunto: 'Water_point', gpxSym: 'Drinking Water' },
  town: { fit: 'service', fitLegacy: 'generic', suunto: 'Building', gpxSym: 'City (Small)' },
  resupply: { fit: 'store', fitLegacy: 'food', suunto: 'Food', gpxSym: 'Shopping Center' },
  food: { fit: 'food', fitLegacy: 'food', suunto: 'Restaurant', gpxSym: 'Restaurant' },
  accommodation: { fit: 'shelter', fitLegacy: 'generic', suunto: 'Hotel', gpxSym: 'Lodging' },
  'caravan-park': { fit: 'campsite', fitLegacy: 'generic', suunto: 'Camping', gpxSym: 'RV Park' },
  teahouse: { fit: 'shelter', fitLegacy: 'generic', suunto: 'Hostel', gpxSym: 'Lodge' },
  'town-access': TURN_OFF_SYMBOLS,
  'resupply-access': TURN_OFF_SYMBOLS,
  'food-access': TURN_OFF_SYMBOLS,
  'hut-access': TURN_OFF_SYMBOLS,
  'campsite-access': TURN_OFF_SYMBOLS,
  'accommodation-access': TURN_OFF_SYMBOLS,
  'caravan-park-access': TURN_OFF_SYMBOLS,
  'teahouse-access': TURN_OFF_SYMBOLS,
  trailhead: { fit: 'generic', fitLegacy: 'generic', suunto: 'Parking', gpxSym: 'Trail Head' },
  'road-crossing': { fit: 'crossing', fitLegacy: 'generic', suunto: 'Road', gpxSym: 'Crossing' },
  'inlet-crossing': { fit: 'crossing', fitLegacy: 'generic', suunto: 'River', gpxSym: 'Crossing' },
  // "Trail break": where the walking route stops at a ferry, river or lake. `alert` is provisional until a device shows it.
  gap: { fit: 'alert', fitLegacy: 'generic', suunto: 'Info', gpxSym: 'Information' },
  junction: { fit: 'generic', fitLegacy: 'generic', suunto: 'Crossroads', gpxSym: 'Waypoint' },
  milestone: { fit: 'mileMarker', fitLegacy: 'generic', suunto: 'Waypoint', gpxSym: 'Mile Marker' },
  'side-trip': { fit: 'generic', fitLegacy: 'generic', suunto: 'Trail', gpxSym: 'Waypoint' },
  mountain: { fit: 'summit', fitLegacy: 'summit', suunto: 'Peak', gpxSym: 'Summit' },
  beach: { fit: 'generic', fitLegacy: 'generic', suunto: 'Beach', gpxSym: 'Beach' },
  endpoint: { fit: 'generic', fitLegacy: 'generic', suunto: 'Waypoint', gpxSym: 'Flag, Green' },
  poi: { fit: 'generic', fitLegacy: 'generic', suunto: 'Sight', gpxSym: 'Scenic Area' },
  waypoint: UNKNOWN_SYMBOLS,
  // A planned resupply stop that is no waypoint shares the `resupply` row above.
  'night-stop': { fit: 'checkpoint', fitLegacy: 'generic', suunto: 'Camp', gpxSym: 'Flag, Green' },
};

/**
 * The symbols for any type string, ours or an imported file's.
 *
 * Order matters. A turn-off (`*-access`, including a `water-access` the
 * taxonomy does not list but the data may carry) is decided *before* any
 * family lookup, so it can never come out as water or a shop. Only then do
 * other people's words (`spring`, `store`, …) borrow the water and resupply
 * rows through `isWaterWaypoint` / `isResupplyWaypoint`.
 */
export function symbolsForWaypointType(type: string | null | undefined): CoursePointSymbols {
  const key = typeof type === 'string' ? type.trim().toLowerCase() : '';
  if (isAccessWaypoint(key)) return TURN_OFF_SYMBOLS;
  if (Object.prototype.hasOwnProperty.call(WAYPOINT_SYMBOLS, key)) {
    return WAYPOINT_SYMBOLS[key as WaypointType];
  }
  if (isWaterWaypoint(key)) return WAYPOINT_SYMBOLS.water;
  if (isResupplyWaypoint(key)) return WAYPOINT_SYMBOLS.resupply;
  return UNKNOWN_SYMBOLS;
}

/**
 * Types left out unless the hiker asks for them: unclassified points and mile
 * markers are 611 of about 2,230 bundled waypoints and would crowd out the
 * rest under a 50-point cap. This is the *initial value* of a visible option,
 * not a rule: the export screen shows it and lets the hiker change it.
 */
export const DEFAULT_EXCLUDED_WAYPOINT_TYPES: readonly string[] = ['waypoint', 'milestone'];

/**
 * Which types survive first when a cap bites: lower is kept first. Read as
 * `TYPE_PRIORITY[type] ?? TYPE_PRIORITY[baseWaypointType(type)]`, so a turn-off
 * ranks with the place it serves (its *rank*, not its symbol).
 * Also an initial value: the order is a judgement and belongs to the hiker.
 */
export const DEFAULT_TYPE_PRIORITY: Readonly<Record<string, number>> = {
  water: 1,
  'water-tank': 1,
  town: 2,
  resupply: 2,
  food: 2,
  teahouse: 2,
  gap: 2,
  hut: 3,
  campsite: 3,
  accommodation: 3,
  'caravan-park': 3,
  endpoint: 4,
  trailhead: 4,
  'road-crossing': 4,
  'inlet-crossing': 4,
  junction: 5,
  'side-trip': 5,
  mountain: 6,
  beach: 6,
  poi: 6,
  milestone: 8,
  waypoint: 8,
};
const UNLISTED_PRIORITY = 7;
/** What a plan stop with no name of its own is called. */
const PLAN_ROLE_NAMES: Record<PlanStopRole, string> = { 'night-stop': 'Night stop', resupply: 'Resupply' };
/** A row of an export screen's waypoint type checklist. */
export interface WaypointTypeCount {
  /** Lower-cased; `waypoint` for one with no type. */
  type: string;
  label: string;
  count: number;
}

/**
 * The waypoint types the route passes in a range, with their counts, before
 * anything is exported: the rows of the type checklist, most frequent first.
 * It is {@link chooseCoursePoints}' own count (the same slice, placement and
 * route-break rule), so the rows add up to the files' `waypointsInRange`.
 * Pass the same `planStops` as the export: a place the plan names is in range
 * by the plan's km.
 */
export function waypointTypesInRange(
  trail: WatchTrail,
  range: KmRange,
  planStops?: readonly PlanStopInput[]
): WaypointTypeCount[] {
  const slice = sliceRoute(trail, range.fromKm, range.toKm);
  const { inRangeByType } = chooseCoursePoints(trail, slice, { maxCoursePoints: 0, excludeTypes: [], planStops });
  return Object.entries(inRangeByType)
    .map(([type, count]) => ({ type, label: waypointTypeLabel(type), count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** A place the plan names is kept before anything else. */
const PLAN_PRIORITY = 0;

/** A place the plan names, in active route km: a night stop a day ends at, or a planned resupply stop. */
export interface PlanStopInput {
  km: number;
  name: string;
  role: PlanStopRole;
  /** The trail waypoint it is, when it is one. */
  waypointId?: string;
}

/**
 * The plan's places for an export, the way `planToGpx` picks them: a night
 * stop for each given day that ends at a stop of the plan, and each planned
 * resupply stop. `plan.stops` are as stored (NOBO-absolute route km, from
 * `planToRoute`); `days` and `resupplyStops` are already in active km.
 *
 * `days` need not be cut to the range. For a range of days, the days being
 * exported or every day of the plan give the same files; for a range that is
 * no set of days (two waypoints, a resupply leg, the whole trail) pass every
 * day of the plan. {@link chooseCoursePoints} keeps only the stops whose km
 * lies inside the range it is given, so a night stop or a resupply stop
 * outside it is never written, and one exactly at either end is.
 */
export function planStopsForExport(input: {
  plan: { direction: PlanDirection; stops: readonly { km: number; name: string; waypointId?: string }[] };
  trail: WatchTrail;
  /** The plan's days: all of them, or just those being exported (see above). */
  days: readonly { endKm: number }[];
  resupplyStops?: readonly { km: number; name: string; optionIds: readonly string[] }[];
}): PlanStopInput[] {
  const stops = stopsToActive([...input.plan.stops], input.plan.direction, input.trail.track.totalDistance);
  const out: PlanStopInput[] = [];
  for (const day of input.days) {
    const stop = stops.find(s => Math.abs(s.km - day.endKm) <= KM_EPSILON);
    if (stop) out.push({ km: stop.km, name: stop.name, role: 'night-stop', waypointId: stop.waypointId });
  }
  for (const stop of input.resupplyStops ?? []) {
    out.push({
      km: stop.km,
      name: stop.name,
      role: 'resupply',
      waypointId: stop.optionIds.length === 1 ? stop.optionIds[0] : undefined,
    });
  }
  return out;
}

export interface CoursePointOptions {
  /** The most course points in the result. A device fact (see {@link WATCH_PRESETS}); required. */
  maxCoursePoints: number;
  /**
   * Types to leave out (exact type strings): the hiker's checklist. Required —
   * {@link DEFAULT_EXCLUDED_WAYPOINT_TYPES} is the initial value a UI shows,
   * never one this module assumes.
   */
  excludeTypes: readonly string[];
  /** When given, only these types (exact strings) are considered; `excludeTypes` still applies. */
  includeTypes?: readonly string[];
  /** Which types survive first when the cap bites. Default {@link DEFAULT_TYPE_PRIORITY}; no UI edits it yet. */
  typePriority?: Readonly<Record<string, number>>;
  /** The plan's night and resupply stops; always considered, whatever their type. */
  planStops?: readonly PlanStopInput[];
}

/** A course point before simplification: chosen, and anchored to a point of the slice. */
export interface CoursePointCandidate {
  name: string;
  /** The Tracknotes type as stored, or the plan role for a place that is no waypoint. */
  type: string;
  /** For a turn-off, the type of the place it serves (`town-access` → `town`); else the type. */
  baseType: string;
  isTurnOff: boolean;
  roles: PlanStopRole[];
  waypointId?: string;
  /** Route km where the route passes it. */
  km: number;
  /** The place itself (a waypoint's own position); absent for a plan stop with no waypoint. */
  place?: { lat: number; lon: number };
  /** The waypoint's `offTrailKm`, when it has one. */
  offTrailKm?: number;
  /** Where in the slice it sits. */
  anchor: { stretch: number; index: number };
  /**
   * Metres it was moved along the route from its own place: off the file's first point
   * ({@link liftOffFirstPoint}), or off a point another course point holds ({@link spreadCoursePoints}).
   */
  movedAlongM?: number;
  symbols: CoursePointSymbols;
  priority: number;
}

export interface CoursePointChoice {
  /** In route order. */
  chosen: CoursePointCandidate[];
  /** In-range waypoints by type, before any filter. */
  inRangeByType: Record<string, number>;
  /** Left out by the type filter. */
  excludedByType: Record<string, number>;
  /** Passed the filter but lost to the cap. */
  cappedByType: Record<string, number>;
}

/**
 * An empty per-type count. A waypoint's type is text from a file someone else
 * may have written, so the object has no prototype: a type of `constructor`,
 * `toString` or `__proto__` is a key like any other, and is counted as one.
 */
function typeCounts(): Record<string, number> {
  return Object.create(null) as Record<string, number>;
}

function bump(counts: Record<string, number>, key: string, by = 1): void {
  counts[key] = (counts[key] ?? 0) + by;
}

/** `map[key]` when `map` itself holds the key, never an inherited property. */
function own<T>(map: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

/**
 * The point of `trail.track.points` a waypoint belongs to, when that can be
 * known: its own track index, or — for a waypoint at a route break's km, which
 * both landings share — the landing nearer the place itself, so "Trail ends"
 * and "Trail resumes" each stay on their own side.
 */
function homeIndex(trail: WatchTrail, wp: PlacedWaypoint, breakStarts: ReadonlySet<number>): number | undefined {
  const trusted = trustedTrackIndex(trail, wp);
  if (trusted !== undefined) return trusted;
  const points = trail.track.points;
  for (const start of breakStarts) {
    if (start >= points.length || Math.abs(points[start].dist - wp.totalDistance) > KM_EPSILON) continue;
    const before = points[start - 1];
    const after = points[start];
    return haversineDistance(wp.lat, wp.lon, before.lat, before.lon) <=
      haversineDistance(wp.lat, wp.lon, after.lat, after.lon)
      ? start - 1
      : start;
  }
  return undefined;
}

/** Where a route position sits in a slice: by source index when the slice holds that point, else by km. */
function anchorIn(slice: RouteSlice, km: number, srcIndex: number | undefined): { stretch: number; index: number } {
  if (srcIndex !== undefined) {
    for (let s = 0; s < slice.stretches.length; s++) {
      const stretch = slice.stretches[s];
      const offset = stretch[0].src === -1 ? 1 : 0;
      if (offset >= stretch.length) continue;
      const local: number = offset + (srcIndex - stretch[offset].src);
      if (local >= offset && local < stretch.length && stretch[local].src === srcIndex)
        return { stretch: s, index: local };
    }
  }
  let best = { stretch: 0, index: 0 };
  let bestDiff = Infinity;
  slice.stretches.forEach((stretch, s) => {
    const at = lowerBound(stretch, km);
    for (const i of [at - 1, at]) {
      if (i < 0 || i >= stretch.length) continue;
      const diff = Math.abs(stretch[i].dist - km);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = { stretch: s, index: i };
      }
    }
  });
  return best;
}

/** The source index of a slice point; an interpolated end takes its neighbour's. */
function sourceIndexAt(slice: RouteSlice, anchor: { stretch: number; index: number }): number {
  const stretch = slice.stretches[anchor.stretch];
  const src = stretch[anchor.index].src;
  if (src >= 0) return src;
  return (stretch[anchor.index + 1] ?? stretch[anchor.index - 1])?.src ?? -1;
}

/** Whether a route break lies between two points of the track: the step into `start` is never walked. */
function breakBetween(a: number, b: number, breakStarts: ReadonlySet<number>): boolean {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  for (const start of breakStarts) if (start > lo && start <= hi) return true;
  return false;
}

/**
 * Choose the course points for a slice: the trail's on-route waypoints in
 * range that pass the type filter, plus the plan's stops, cut to the cap by
 * priority (and, within the priority that overflows, evenly along the route).
 *
 * POIs are never read. `stretches` narrows the choice to some stretches of the
 * slice (for one file per stretch).
 */
export function chooseCoursePoints(
  trail: WatchTrail,
  slice: RouteSlice,
  options: CoursePointOptions,
  stretches?: ReadonlySet<number>
): CoursePointChoice {
  const exclude = new Set(options.excludeTypes.map(t => t.trim().toLowerCase()));
  const include = options.includeTypes ? new Set(options.includeTypes.map(t => t.trim().toLowerCase())) : null;
  const priorities = options.typePriority ?? DEFAULT_TYPE_PRIORITY;
  const inRangeByType = typeCounts();
  const excludedByType = typeCounts();
  const cappedByType = typeCounts();
  const inRange = (km: number): boolean => km >= slice.fromKm - KM_EPSILON && km <= slice.toKm + KM_EPSILON;
  const wantsStretch = (anchor: { stretch: number }): boolean => !stretches || stretches.has(anchor.stretch);

  const planById = new Map<string, PlanStopInput[]>();
  const loosePlanStops: PlanStopInput[] = [];
  const waypoints = placedWaypoints(trail);
  const waypointIds = new Set(waypoints.map(wp => wp.id).filter(Boolean));
  for (const stop of options.planStops ?? []) {
    if (!inRange(stop.km)) continue;
    if (stop.waypointId && waypointIds.has(stop.waypointId)) {
      const list = planById.get(stop.waypointId) ?? [];
      list.push(stop);
      planById.set(stop.waypointId, list);
    } else {
      loosePlanStops.push(stop);
    }
  }

  const candidates: CoursePointCandidate[] = [];
  const seenIds = new Set<string>();
  const breakStarts = trackBreakStarts(trail);
  if (slice.stretches.length > 0) {
    for (const wp of waypoints) {
      // A trail lists a place once per pass; a plan role attaches to the first pass.
      const planRoles = wp.id && !seenIds.has(wp.id) ? (planById.get(wp.id) ?? []) : [];
      // A place the plan names is in range by the plan's km: its own track point can sit a few
      // metres past the day's end (stop km are rounded), and it is then put on the slice's end.
      const km = planRoles.length > 0 ? planRoles[0].km : waypointKm(trail, wp);
      if (!inRange(km)) continue;
      const home = homeIndex(trail, wp, breakStarts);
      const anchor = anchorIn(slice, km, home);
      // Its own point is on the far side of a route break the slice stops at: not on this stretch at all.
      if (home !== undefined && breakBetween(home, sourceIndexAt(slice, anchor), breakStarts)) continue;
      if (!wantsStretch(anchor)) continue;
      anchor.index = endIndexWithin(slice.stretches[anchor.stretch], anchor.index, km);
      const type = wp.type;
      bump(inRangeByType, type);
      if (wp.id) seenIds.add(wp.id);
      if (planRoles.length === 0 && (exclude.has(type) || (include !== null && !include.has(type)))) {
        bump(excludedByType, type);
        continue;
      }
      const base = baseWaypointType(type);
      candidates.push({
        name: wp.name,
        type,
        baseType: base,
        isTurnOff: isAccessWaypoint(type),
        roles: [...new Set(planRoles.map(stop => stop.role))],
        waypointId: wp.id,
        km,
        place: { lat: wp.lat, lon: wp.lon },
        ...(finite(wp.offTrailKm) && wp.offTrailKm > 0 ? { offTrailKm: wp.offTrailKm } : {}),
        anchor,
        symbols: symbolsForWaypointType(type),
        priority:
          planRoles.length > 0 ? PLAN_PRIORITY : (own(priorities, type) ?? own(priorities, base) ?? UNLISTED_PRIORITY),
      });
    }
    for (const stop of loosePlanStops) {
      const anchor = anchorIn(slice, stop.km, undefined);
      if (!wantsStretch(anchor)) continue;
      anchor.index = endIndexWithin(slice.stretches[anchor.stretch], anchor.index, stop.km);
      const same = candidates.find(
        c => c.type === stop.role && c.name === stop.name && Math.abs(c.km - stop.km) <= KM_EPSILON
      );
      if (same) continue;
      candidates.push({
        name: String(stop.name ?? '').trim() || PLAN_ROLE_NAMES[stop.role],
        type: stop.role,
        baseType: stop.role,
        isTurnOff: false,
        roles: [stop.role],
        km: stop.km,
        anchor,
        symbols: WAYPOINT_SYMBOLS[stop.role],
        priority: PLAN_PRIORITY,
      });
    }
  }

  const byRoute = (a: CoursePointCandidate, b: CoursePointCandidate): number =>
    a.anchor.stretch - b.anchor.stretch || a.anchor.index - b.anchor.index || a.km - b.km;
  candidates.sort(byRoute);

  const cap = Math.max(0, Math.floor(options.maxCoursePoints));
  let chosen = candidates;
  if (candidates.length > cap) {
    chosen = [];
    const tiers = [...new Set(candidates.map(c => c.priority))].sort((x, y) => x - y);
    for (const tier of tiers) {
      const inTier = candidates.filter(c => c.priority === tier);
      const room = cap - chosen.length;
      if (inTier.length <= room) {
        chosen.push(...inTier);
        continue;
      }
      const picked = new Set<number>();
      for (let k = 0; k < room; k++) picked.add(Math.floor(((k + 0.5) * inTier.length) / room));
      inTier.forEach((c, i) => {
        if (picked.has(i)) chosen.push(c);
      });
    }
    const kept = new Set(chosen);
    for (const c of candidates) if (!kept.has(c)) bump(cappedByType, c.type);
    chosen.sort(byRoute);
  }
  return { chosen, inRangeByType, excludedByType, cappedByType };
}

/** The slice indices course points sit on, per stretch: `simplifyToBudget`'s `mustKeep`. */
/**
 * A place whose km is an end of its stretch sits on that end's track point.
 *
 * Its own track point can be a few points short of the end at the same km: a
 * trail's `dist` is rounded (to 0.1 km in the phone's copies), so the slice of
 * a day that ends "at 7.9" runs to the last point reading 7.9 while the stop
 * the day ends at is the first. Left there, the stop of Six Foot Track's day 1
 * was 59 m before the end of its own course and a watch drew a last leg from
 * it to "End". Within `KM_EPSILON` the data cannot tell the two apart, so the
 * place that ends (or starts) the stretch is put on its last (or first) point.
 */
function endIndexWithin(stretch: readonly SlicePoint[], index: number, km: number): number {
  const last = stretch.length - 1;
  if (Math.abs(km - stretch[last].dist) <= KM_EPSILON) return last;
  if (Math.abs(km - stretch[0].dist) <= KM_EPSILON) return 0;
  return index;
}

/**
 * How far along the route a course point on a file's first track point is
 * moved, m: to the first point of the track between the first two figures
 * from the start, else to a point added at the third.
 *
 * COROS's app (4.12.8, device test of 13 December 2026) imports a GPX
 * `<wpt>` that sits on the route's first track point and then shows no
 * checkpoint for it: two waypoints at 0 m were dropped while one 58 m in was
 * kept. Where its cut-off lies between is not known, and Garmin's and
 * Suunto's importers are untested, so a start-point waypoint is moved a
 * short way in for every brand: far enough to be past the first point by
 * more than position noise, near enough that it still marks the start (well
 * inside the 35 m Garmin Connect allows between a waypoint and the track).
 * These are geometry for importers, not a hiker's figures.
 */
export const START_COURSE_POINT_MIN_M = 10;
export const START_COURSE_POINT_MAX_M = 50;
const START_COURSE_POINT_ADDED_AT_M = 25;

/**
 * Moves every chosen course point anchored on the first point of one of
 * `stretches` a short way along it (see {@link START_COURSE_POINT_MIN_M}),
 * onto an existing track point where one lies in reach, else onto a point
 * interpolated into the slice (the thinned tracks have steps of 200 m). The
 * anchors of the other chosen points on that stretch follow the insertion.
 * A stretch too short to hold such a point is left as it is. Mutates `slice`
 * and `chosen`.
 */
export function liftOffFirstPoint(
  slice: RouteSlice,
  chosen: readonly CoursePointCandidate[],
  stretches?: ReadonlySet<number>
): void {
  slice.stretches.forEach((_, s) => {
    if (stretches && !stretches.has(s)) return;
    const atStart = chosen.filter(c => c.anchor.stretch === s && c.anchor.index === 0);
    if (atStart.length === 0) return;
    const to = pointAlong(slice, chosen, s, 0, 1, {
      minM: START_COURSE_POINT_MIN_M,
      maxM: START_COURSE_POINT_MAX_M,
      addAtM: START_COURSE_POINT_ADDED_AT_M,
    });
    if (!to) return;
    for (const c of atStart) {
      c.anchor.index = to.index;
      c.movedAlongM = (c.movedAlongM ?? 0) + to.alongM;
    }
  });
}

/**
 * The nearest point of a stretch from `minM` to `maxM` along the track from
 * the point at `from`, walking forward (`step` 1) or back (-1); where the
 * track has none there, a point interpolated `addAtM` from it is added to the
 * slice, and the anchors of `chosen` after it follow. Null when the stretch
 * ends first: its own first and last points are never given out, since they
 * are where a place that starts or ends the file sits.
 *
 * Measured by position: `dist` is too coarse for tens of metres.
 */
function pointAlong(
  slice: RouteSlice,
  chosen: readonly CoursePointCandidate[],
  s: number,
  from: number,
  step: 1 | -1,
  band: { minM: number; maxM: number; addAtM: number }
): { index: number; alongM: number } | null {
  const stretch = slice.stretches[s];
  let along = 0;
  for (let j = from + step; j >= 0 && j < stretch.length; j += step) {
    const before = along;
    const a = stretch[j - step];
    const b = stretch[j];
    along += haversineDistance(a.lat, a.lon, b.lat, b.lon);
    if (along < band.minM) continue;
    if (along <= band.maxM) return j > 0 && j < stretch.length - 1 ? { index: j, alongM: along } : null;
    if (before >= band.addAtM) return null;
    const t = (band.addAtM - before) / (along - before);
    const added: SlicePoint = {
      lat: a.lat + (b.lat - a.lat) * t,
      lon: a.lon + (b.lon - a.lon) * t,
      dist: a.dist + (b.dist - a.dist) * t,
      src: -1,
    };
    if (finite(a.ele) && finite(b.ele)) added.ele = a.ele + (b.ele - a.ele) * t;
    // Between the two: at `j` walking forward, after `j` walking back.
    const at = step === 1 ? j : j + 1;
    stretch.splice(at, 0, added);
    for (const c of chosen) if (c.anchor.stretch === s && c.anchor.index >= at) c.anchor.index++;
    return { index: at, alongM: band.addAtM };
  }
  return null;
}

/**
 * How far apart two course points that would share a track point are put, m:
 * the later one goes to the next point of the track between the first two
 * figures on, else to a point added at the third.
 *
 * COROS's app keeps one checkpoint per position (device test, 13 December
 * 2026: Pulpit Hill and Katoomba, both at 19 m, came through as Pulpit Hill
 * alone), and a watch that did keep both would draw one over the other. So
 * no two course points of a file are written at one position: enough apart
 * to be two places to an importer, near enough that each still marks its own.
 * Geometry for importers, not a hiker's figures.
 */
export const COURSE_POINT_APART_MIN_M = 5;
export const COURSE_POINT_APART_MAX_M = 30;
const COURSE_POINT_APART_ADDED_AT_M = 10;

/**
 * Gives every chosen course point of `stretches` a track point of its own.
 * Where several share one, the first keeps it and each later one moves to the
 * next point along the route (see {@link COURSE_POINT_APART_MIN_M}); at the
 * last point of a stretch they are laid out backwards instead, the place the
 * plan names (the night stop) keeping the end. One that cannot be placed (the
 * stretch runs out) stays where it is. Mutates `slice` and `chosen`.
 */
export function spreadCoursePoints(
  slice: RouteSlice,
  chosen: readonly CoursePointCandidate[],
  stretches?: ReadonlySet<number>
): void {
  const band = {
    minM: COURSE_POINT_APART_MIN_M,
    maxM: COURSE_POINT_APART_MAX_M,
    addAtM: COURSE_POINT_APART_ADDED_AT_M,
  };
  const move = (c: CoursePointCandidate, to: { index: number; alongM: number }, extraM: number): number => {
    c.anchor.index = to.index;
    c.movedAlongM = (c.movedAlongM ?? 0) + extraM + to.alongM;
    return extraM + to.alongM;
  };
  slice.stretches.forEach((stretch, s) => {
    if (stretches && !stretches.has(s)) return;
    const here = chosen.filter(c => c.anchor.stretch === s);
    if (here.length < 2) return;

    // The end first: those on the last point go back from it, the plan's place staying on it.
    const atEnd = here.filter(c => c.anchor.index === stretch.length - 1);
    const keeper = [...atEnd].reverse().find(c => c.roles.length > 0) ?? atEnd[atEnd.length - 1];
    let fromEnd = 0;
    let back: CoursePointCandidate | undefined = keeper;
    for (const c of atEnd.filter(other => other !== keeper).reverse()) {
      const to = back ? pointAlong(slice, chosen, s, back.anchor.index, -1, band) : null;
      if (!to) break;
      fromEnd = move(c, to, fromEnd);
      back = c;
    }

    // Then along the route: a point already taken sends the next one on.
    const ended = new Set(atEnd);
    const inOrder = here.filter(c => !ended.has(c)).sort((a, b) => a.anchor.index - b.anchor.index);
    let taken = -1;
    let carried = 0;
    for (const c of inOrder) {
      if (c.anchor.index > taken) {
        taken = c.anchor.index;
        carried = 0;
        continue;
      }
      const to = pointAlong(slice, chosen, s, taken, 1, band);
      // Never onto, or past, a point the end's places hold (read after the call: a point added moves them on).
      const firstAtEnd = Math.min(...atEnd.map(e => e.anchor.index), Infinity);
      if (!to || to.index >= firstAtEnd) continue;
      carried = move(c, to, carried);
      taken = to.index;
    }
  });
}

export function mustKeepFor(slice: RouteSlice, chosen: readonly CoursePointCandidate[]): Set<number>[] {
  const sets = slice.stretches.map(() => new Set<number>());
  for (const c of chosen) sets[c.anchor.stretch]?.add(c.anchor.index);
  return sets;
}

/** A course point, on a kept track point. */
export interface WatchCoursePoint {
  /** Full name, as the trail or plan has it. */
  name: string;
  /** Name cut to the limit given to {@link buildWatchRoute}; equal to `name` without one. */
  shortName: string;
  type: string;
  baseType: string;
  isTurnOff: boolean;
  roles: PlanStopRole[];
  waypointId?: string;
  symbols: CoursePointSymbols;
  /** Position: exactly that of `stretches[stretch][index]`, so a `<wpt>` written from it sits on a track point. */
  lat: number;
  lon: number;
  ele?: number | null;
  stretch: number;
  index: number;
  /** Route km of that track point. */
  km: number;
  /** Km from the start of the slice, along the route's km ladder. */
  kmFromStart: number;
  /** The place itself, when it is a waypoint. */
  place?: { lat: number; lon: number };
  /** Metres from the place to where the course point sits on the route, in a straight line (0 without a place). */
  offRouteM: number;
  /** The walk from the route to the place, km, when the trail data gives one. */
  offTrailKm?: number;
  /** Metres along the route the point was moved to reach a kept track point; 0 unless `mustKeep` was given up. */
  snapM: number;
}

/**
 * Put each chosen course point on the nearest kept track point of its stretch.
 * With the candidates' anchors passed to `simplifyToBudget` as `mustKeep`, the
 * nearest kept point *is* the anchor and `snapM` is 0.
 */
export function snapCoursePoints(
  slice: RouteSlice,
  simplified: Pick<SimplifyResult<SlicePoint>, 'stretches' | 'keptIndices'>,
  chosen: readonly CoursePointCandidate[]
): WatchCoursePoint[] {
  const out: WatchCoursePoint[] = [];
  for (const c of chosen) {
    const source = slice.stretches[c.anchor.stretch];
    const kept = simplified.keptIndices[c.anchor.stretch];
    if (!source || !kept || kept.length === 0) continue;
    const want = source[c.anchor.index];
    // Nearest kept point along the route (by km, not by index count).
    let lo = 0;
    let hi = kept.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (kept[mid] < c.anchor.index) lo = mid + 1;
      else hi = mid;
    }
    let k = lo;
    // Its own point, when kept, is where it goes: km alone cannot say so where several points read the same.
    if (
      kept[lo] !== c.anchor.index &&
      lo > 0 &&
      Math.abs(source[kept[lo - 1]].dist - want.dist) <= Math.abs(source[kept[lo]].dist - want.dist)
    )
      k = lo - 1;
    const at = source[kept[k]];
    out.push({
      name: c.name,
      shortName: c.name,
      type: c.type,
      baseType: c.baseType,
      isTurnOff: c.isTurnOff,
      roles: c.roles,
      waypointId: c.waypointId,
      symbols: c.symbols,
      lat: at.lat,
      lon: at.lon,
      ele: at.ele,
      stretch: c.anchor.stretch,
      index: k,
      km: at.dist,
      kmFromStart: at.dist - slice.fromKm,
      place: c.place,
      offRouteM: c.place ? haversineDistance(c.place.lat, c.place.lon, at.lat, at.lon) : 0,
      ...(c.offTrailKm !== undefined ? { offTrailKm: c.offTrailKm } : {}),
      snapM: Math.abs(at.dist - want.dist) * 1000 + (c.movedAlongM ?? 0),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 4. Names
// ---------------------------------------------------------------------------

const FOLD_MAP: Record<string, string> = {
  ø: 'o',
  Ø: 'O',
  æ: 'ae',
  Æ: 'AE',
  œ: 'oe',
  Œ: 'OE',
  ß: 'ss',
  ł: 'l',
  Ł: 'L',
  đ: 'd',
  Đ: 'D',
  þ: 'th',
  Þ: 'Th',
  ð: 'd',
  '→': '>',
  '←': '<',
  '–': '-',
  '—': '-',
  '‘': "'",
  '’': "'",
  '“': '"',
  '”': '"',
  '…': '...',
  '·': '-',
  '×': 'x',
};

/**
 * ASCII only: diacritics dropped (Ōtaki → Otaki), a few letters and
 * punctuation marks spelled out, and anything else removed. A name with no
 * Latin letters at all (a Japanese temple name) comes back empty;
 * {@link shortenName} and {@link courseName} keep such a name as it is rather
 * than fold it to nothing.
 */
export function foldToAscii(text: string): string {
  let out = '';
  for (const char of text.normalize('NFKD')) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x300 && code <= 0x36f) continue;
    if (code >= 0x20 && code < 0x7f) out += char;
    else if (FOLD_MAP[char] !== undefined) out += FOLD_MAP[char];
    else if (char === '\t' || char === '\n' || char === '\r' || code === 0xa0) out += ' ';
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** UTF-8 length of a string, counted by hand (no `TextEncoder`: `src/lib` does not assume one). */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

export interface NameLimit {
  /** The most the device shows or stores. */
  maxLength: number;
  /** What `maxLength` counts: characters (code points; default) or UTF-8 bytes (a FIT string field). */
  unit?: 'chars' | 'bytes';
  /**
   * Also at most this many UTF-8 bytes, whatever `maxLength` counts: what a
   * FIT string field carries. Applied here, before names are made distinct, so
   * a writer never has to cut a name again.
   */
  maxBytes?: number;
  /** Fold to ASCII first, for devices whose fonts lack macrons and the like. Default false. */
  ascii?: boolean;
  /** Try common abbreviations (Junction → Jct) before cutting. Default true. */
  abbreviate?: boolean;
}

function lengthOf(text: string, unit: 'chars' | 'bytes'): number {
  if (unit === 'bytes') return utf8Length(text);
  let n = 0;
  for (const _ of text) n++;
  return n;
}

/** A name ready to measure: folded when asked (unless that leaves nothing), NFC, single spaces. */
function cleanName(text: string | undefined, ascii: boolean | undefined): string {
  if (!text) return '';
  const folded = ascii && !foldLosesTheName(text) ? foldToAscii(text) : '';
  return (folded || text.normalize('NFC')).replace(/\s+/g, ' ').trim();
}

/**
 * Whether folding to ASCII would drop most of what a name says: "第1番 霊山寺"
 * folds to "1" and "Камень 3" to "3", which name nothing, so such a name is
 * kept as written (as one with no ASCII in it at all always was). Counted over
 * the characters that carry the name — not spaces, ASCII digits or
 * punctuation, or combining marks — a name is kept unfolded when fewer than
 * half of them survive. "Café 東京" still folds (to "Cafe"), and every
 * accented Latin name folds as before.
 */
function foldLosesTheName(text: string): boolean {
  let carrying = 0;
  let kept = 0;
  for (const char of text.normalize('NFKD')) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x300 && code <= 0x36f) continue;
    const asciiLetter = (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
    if (code < 0x80 && !asciiLetter) continue;
    if (code === 0xa0 || char.trim() === '') continue;
    carrying++;
    if (asciiLetter || FOLD_MAP[char] !== undefined) kept++;
  }
  return carrying > 0 && kept * 2 < carrying;
}

/** Whole words only, English: applied in order, and only while the name is still too long. */
const ABBREVIATIONS: readonly [RegExp, string][] = [
  [/\bNational Park\b/gi, 'NP'],
  [/\bConservation Park\b/gi, 'CP'],
  [/\bCar ?park\b/gi, 'Cpk'],
  [/\bCampground\b/gi, 'Camp'],
  [/\bCampsite\b/gi, 'Camp'],
  [/\bCamp ?site\b/gi, 'Camp'],
  [/\bJunction\b/gi, 'Jct'],
  [/\bTrailhead\b/gi, 'TH'],
  [/\bCrossing\b/gi, 'Xing'],
  [/\bMountain\b/gi, 'Mtn'],
  [/\bMount\b/gi, 'Mt'],
  [/\bHighway\b/gi, 'Hwy'],
  [/\bRoad\b/gi, 'Rd'],
  [/\bStreet\b/gi, 'St'],
  [/\bTrack\b/gi, 'Tk'],
  [/\bTrail\b/gi, 'Tr'],
  [/\bCreek\b/gi, 'Ck'],
  [/\bRiver\b/gi, 'R'],
  [/\bLake\b/gi, 'Lk'],
  [/\bPoint\b/gi, 'Pt'],
  [/\bSaddle\b/gi, 'Sdl'],
  [/\bShelter\b/gi, 'Shltr'],
  [/\bStation\b/gi, 'Stn'],
  [/\bBridge\b/gi, 'Br'],
  [/\bReserve\b/gi, 'Res'],
  [/\bNorth\b/gi, 'N'],
  [/\bSouth\b/gi, 'S'],
  [/\bEast\b/gi, 'E'],
  [/\bWest\b/gi, 'W'],
];

function cutTo(text: string, maxLength: number, unit: 'chars' | 'bytes'): string {
  let out = '';
  let used = 0;
  for (const char of text) {
    const size = unit === 'bytes' ? utf8Length(char) : 1;
    if (used + size > maxLength) break;
    out += char;
    used += size;
  }
  return out.replace(/[\s\-–—,;:/(>→]+$/u, '');
}

/**
 * A name that fits: unchanged when it already does; otherwise, in order, its
 * bracketed asides dropped ("Waterton Park (Alberta) (access: …)" →
 * "Waterton Park"), what follows a spaced dash dropped ("Trail ends -
 * Whangārei Heads" → "Trail ends"), common words abbreviated, and finally cut — never inside a
 * character, with the start kept because watches show the start. With
 * `ascii`, a name with no Latin letters is kept as it is and only cut.
 */
export function shortenName(text: string, limit: NameLimit): string {
  return withinBytes(limit, stepped => shortenNameTo(text, stepped));
}

/** Whether a name is inside both of a limit's bounds. */
function withinLimit(text: string, limit: NameLimit): boolean {
  if (lengthOf(text, limit.unit ?? 'chars') > Math.max(0, Math.floor(limit.maxLength))) return false;
  return limit.maxBytes === undefined || utf8Length(text) <= Math.max(0, Math.floor(limit.maxBytes));
}

/**
 * Run a shortener under `limit.maxBytes` too: when its result is over the
 * byte cap (multi-byte names only), the length is stepped down until it fits,
 * so the name keeps as much as both bounds allow.
 */
function withinBytes(limit: NameLimit, shorten: (limit: NameLimit) => string): string {
  let result = shorten(limit);
  if (withinLimit(result, limit)) return result;
  // A character is at least a byte, so nothing longer than `maxBytes` can fit: the step-down
  // starts there, and takes at most `maxBytes` steps however large the length the hiker typed.
  const from = Math.min(Math.floor(limit.maxLength) - 1, Math.max(0, Math.floor(limit.maxBytes ?? 0)));
  for (let n = from; n >= 1; n--) {
    result = shorten({ ...limit, maxLength: n });
    if (withinLimit(result, limit)) return result;
  }
  return cutTo(result, Math.max(0, Math.floor(limit.maxBytes ?? 0)), 'bytes');
}

function shortenNameTo(text: string, limit: NameLimit): string {
  const unit = limit.unit ?? 'chars';
  const max = Math.max(0, Math.floor(limit.maxLength));
  let name = cleanName(text, limit.ascii);
  const fits = (): boolean => lengthOf(name, unit) <= max;
  if (fits()) return name;

  const bare = name.replace(/\s*[([][^)\]]*[)\]]?/g, '').trim();
  if (bare) name = bare;
  if (fits()) return name;

  // "Trail ends - Whangārei Heads" → "Trail ends": the part before a spaced dash is the name.
  const head = name.split(/\s+[-–—]\s+/)[0].trim();
  if (head) name = head;
  if (fits()) return name;

  if (limit.abbreviate !== false) {
    for (const [pattern, short] of ABBREVIATIONS) {
      name = name.replace(pattern, short);
      if (fits()) return name;
    }
  }
  return cutTo(name, max, unit);
}

/**
 * Names made distinct after cutting: the second and later of a set of equal
 * names end in 2, 3, … within the same limit ("Water tank", "Water tan2"), so
 * two places a watch lists do not read as one. The first keeps its name.
 */
export function distinctNames(names: readonly string[], limit: NameLimit): string[] {
  const unit = limit.unit ?? 'chars';
  const max = Math.max(0, Math.floor(limit.maxLength));
  const used = new Set<string>();
  const next = new Map<string, number>();
  return names.map(name => {
    if (!used.has(name)) {
      used.add(name);
      return name;
    }
    let n = next.get(name) ?? 2;
    for (; n < 1000; n++) {
      const suffix = String(n);
      let candidate = name + suffix;
      for (let room = max - lengthOf(suffix, unit); !withinLimit(candidate, limit) && room >= 0; room--) {
        candidate = cutTo(name, room, unit) + suffix;
      }
      if (!used.has(candidate) && withinLimit(candidate, limit)) {
        used.add(candidate);
        next.set(name, n + 1);
        return candidate;
      }
    }
    return name;
  });
}

/** Initials of a trail name ("Te Araroa" → "TA", "Great North Walk" → "GNW"), for when it has no short name that fits. */
export function trailCode(trailName: string): string {
  const words = foldToAscii(trailName)
    .split(/[^A-Za-z0-9]+/)
    .filter(word => word && !/^(the|of|and|to)$/i.test(word));
  return words.map(word => word[0].toUpperCase()).join('');
}

export interface CourseNameParts {
  /** `config.name`. */
  trailName: string;
  /** `config.shortName`; used as the prefix when it is at most 5 characters, else the initials are. */
  trailShortName?: string;
  /** The day, or the first of several; `of` (the plan's day count) pads it so a watch's list sorts (D03 before D12). */
  day?: { number: number; through?: number; of?: number };
  /** Where the slice starts and ends (`ComputedDay.startName` / `endName`, or the section's waypoints). */
  from?: string;
  to?: string;
  /** Which stretch of a slice cut by a route break, when each is a file of its own: adds a, b, c. */
  part?: { index: number; count: number };
}

/**
 * A course name for a watch's list: the distinguishing part first
 * ("TA D12 Ōtaki→Waikanae"), stepping down as the limit tightens:
 *
 *   TA D12 Ōtaki→Waikanae   both ends
 *   TA D12 Waikanae         where the day ends (what the hiker is walking to)
 *   TA D12 Waikan           …cut
 *   TA D12                  the tag alone
 *   D12                     no trail prefix
 *
 * A whole-trail or plain section name (no day) keeps both ends as long as it
 * can, cutting each to half the room. The arrow is `>` with `ascii`.
 */
export function courseName(parts: CourseNameParts, limit: NameLimit): string {
  return withinBytes(limit, stepped => courseNameTo(parts, stepped));
}

function courseNameTo(parts: CourseNameParts, limit: NameLimit): string {
  const unit = limit.unit ?? 'chars';
  const max = Math.max(0, Math.floor(limit.maxLength));
  const clean = (text: string | undefined): string => cleanName(text, limit.ascii);
  const len = (text: string): number => lengthOf(text, unit);
  const arrow = limit.ascii ? '>' : '→';

  const short = clean(parts.trailShortName);
  const prefix = short && len(short) <= 5 ? short : trailCode(parts.trailName);
  const letter = parts.part && parts.part.count > 1 ? String.fromCharCode(97 + (parts.part.index % 26)) : '';
  let dayTag = '';
  if (parts.day) {
    const width = parts.day.of ? String(parts.day.of).length : 1;
    const pad = (n: number): string => String(n).padStart(width, '0');
    dayTag = `D${pad(parts.day.number)}`;
    if (parts.day.through !== undefined && parts.day.through !== parts.day.number)
      dayTag += `-${pad(parts.day.through)}`;
  }
  const from = clean(parts.from);
  const to = clean(parts.to);

  if (!dayTag && !from && !to) {
    // The whole trail.
    const whole = clean(parts.trailShortName) || clean(parts.trailName);
    if (!letter) return shortenName(whole, limit);
    const head = shortenName(whole, { ...limit, maxLength: Math.max(0, max - 2) });
    return head ? `${head} ${letter}` : cutTo(prefix + letter, max, unit);
  }

  const tag = [prefix, dayTag + letter].filter(Boolean).join(' ');
  const room = max - len(tag) - 1;
  const candidates: string[] = [];
  if (from && to) candidates.push(`${tag} ${from}${arrow}${to}`);
  if (dayTag && to) {
    candidates.push(`${tag} ${to}`);
    if (room >= 3) candidates.push(`${tag} ${shortenName(to, { ...limit, maxLength: room })}`);
  } else if (from && to) {
    const each = Math.floor((room - len(arrow)) / 2);
    if (each >= 3) {
      const head = shortenName(from, { ...limit, maxLength: each });
      const tail = shortenName(to, { ...limit, maxLength: room - len(arrow) - len(head) });
      if (head && tail) candidates.push(`${tag} ${head}${arrow}${tail}`);
    }
  } else if (letter && (from || to) && room - len(arrow) >= 3) {
    // One end of a lettered part is known: the arrow says which, so "a →Harbour" and "b Harbour→" read apart.
    const end = shortenName(from || to, { ...limit, maxLength: room - len(arrow) });
    candidates.push(from ? `${tag} ${end}${arrow}` : `${tag} ${arrow}${end}`);
  } else if ((from || to) && room >= 3) {
    candidates.push(`${tag} ${shortenName(from || to, { ...limit, maxLength: room })}`);
  }
  candidates.push(tag);
  if (dayTag) candidates.push(dayTag + letter);
  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    if (trimmed && len(trimmed) <= max) return trimmed;
  }
  return cutTo(dayTag ? dayTag + letter : tag, max, unit);
}

// ---------------------------------------------------------------------------
// Device presets (facts about devices, with how sure we are)
// ---------------------------------------------------------------------------

export interface WatchPreset {
  label: string;
  /** Track points per file. */
  maxTrackPoints: number;
  /** Course points (waypoints) per file. */
  maxCoursePoints: number;
  /** Course (route) name and course point name limits, in characters. */
  courseNameChars: number;
  pointNameChars: number;
  /** Where the figures come from; "assumed" means no source, a cautious guess to be replaced by a device test. */
  basis: string;
  /** A fact the screen shows beside the fields, when one figure is known to vary by model. */
  note?: string;
  /** A switch for older models that changes one figure. */
  olderModels?: { label: string; maxTrackPoints: number };
}

/**
 * Starting figures per watch brand, from `plans/watch-export.md` section 3
 * ("Budgets and presets"). They are the **initial values of visible, editable
 * fields** — track points, waypoints, name lengths — and nothing in `src/lib`
 * reads them for the hiker: every function here takes the figures as
 * parameters. Only Polar's point counts are documented by a vendor; the rest
 * are field reports or cautious assumptions, and every name length is an
 * assumption until a device test replaces it.
 */
export type WatchPresetId = 'garmin' | 'coros' | 'suunto' | 'polar' | 'other';

export const WATCH_PRESETS: Readonly<Record<WatchPresetId, WatchPreset>> = {
  garmin: {
    label: 'Garmin',
    maxTrackPoints: 10000,
    maxCoursePoints: 50,
    courseNameChars: 15,
    pointNameChars: 15,
    basis:
      'No published track limit; lag reported above 10-14k points. Older watches cap at 50 course points (reported). Names assumed.',
    note: 'Newer Garmin watches (fenix 5 Plus and later, Forerunner 945/955, Edge) take 200 waypoints.',
  },
  coros: {
    label: 'COROS',
    maxTrackPoints: 5000,
    maxCoursePoints: 199,
    courseNameChars: 24,
    pointNameChars: 16,
    basis:
      'COROS recommends fewer than 200 waypoints (DURA). Track point limit undocumented: 5000 assumed. Names assumed.',
  },
  suunto: {
    label: 'Suunto',
    maxTrackPoints: 2000,
    maxCoursePoints: 100,
    courseNameChars: 24,
    pointNameChars: 16,
    basis:
      'No published limits; forum reports of trouble editing routes over 500 points and of splitting over 40 km. All assumed.',
  },
  polar: {
    label: 'Polar',
    maxTrackPoints: 1500,
    maxCoursePoints: 50,
    courseNameChars: 15,
    pointNameChars: 10,
    basis:
      'Polar documents compression to 1500 points (Grit X2, Vantage V3/M3) and to 500 on older watches. Waypoint handling undocumented (assume dropped); names assumed.',
    olderModels: { label: 'Grit X / Vantage V2 and older', maxTrackPoints: 500 },
  },
  other: {
    label: 'Other watch',
    maxTrackPoints: 1000,
    maxCoursePoints: 50,
    courseNameChars: 15,
    pointNameChars: 10,
    basis: 'Under every known limit: fits Polar (1500), Garmin (50 course points), COROS (fewer than 200).',
  },
};

/**
 * Garmin Connect's GPX import turns a `<wpt>` into a course point only when it
 * lies within about this far of the track (reported), and Suunto needs it
 * exactly on a track point. Snapped course points satisfy both; this is here
 * for a writer that is tempted to write the place's own position instead.
 */
export const GARMIN_GPX_WAYPOINT_SNAP_M = 35;

// ---------------------------------------------------------------------------
// The whole thing
// ---------------------------------------------------------------------------

export interface WatchRouteOptions extends CoursePointOptions {
  fromKm: number;
  toKm: number;
  /** Track point budget (a device fact; see {@link WATCH_PRESETS}). */
  maxTrackPoints: number;
  /**
   * What the two budgets apply to. `'stretch'` (default): each stretch between
   * route breaks is a file of its own and gets the whole budget — the only
   * shape `watch-export` writes, since a route break is always a file boundary.
   * `'route'`: all stretches share one budget, for a single multi-segment
   * file; kept for a device experiment and not reachable from a UI.
   */
  budgetPer?: 'stretch' | 'route';
  minToleranceM?: number;
  /**
   * Report source steps longer than this (m). No default: what counts as "too
   * far between points to follow" is the hiker's call. Without it only the
   * longest step is reported.
   */
  flagSegmentsOverM?: number;
  /** Shorten course point names to this, and number the ones that come out equal. */
  pointNameLimit?: NameLimit;
}

export interface WatchRouteStretch {
  points: SlicePoint[];
  fromKm: number;
  toKm: number;
  inputPoints: number;
  toleranceM: number;
  maxErrorM: number;
  /** Longest step of this stretch's *source* points, m. */
  longestSourceSegmentM: number;
  /**
   * The place at each end of this stretch, when one is there: the landing
   * of a route break ("Trail ends - Devonport" → "Devonport"), else the
   * nearest town, hut, trailhead or other named place within `END_NAME_KM`
   * (never a tap, a toilet, a mile marker or an unclassified point), else
   * the place on the other side of the break it ends at. What a part of a
   * range cut by a break is named from, since the range's own end names fit
   * only its first and last part.
   */
  startName?: string;
  endName?: string;
  /**
   * This stretch's waypoint counts by type (in range, left out by the type
   * filter, lost to the cap). Present with `budgetPer: 'stretch'`, where the
   * cap is applied per stretch; with one shared budget see `WatchRoute.stats`.
   */
  waypoints?: Pick<CoursePointChoice, 'inRangeByType' | 'excludedByType' | 'cappedByType'>;
}

export interface WatchRoute {
  fromKm: number;
  toKm: number;
  /** One per walkable stretch; a writer makes each a file or a segment, never one joined line. */
  stretches: WatchRouteStretch[];
  /** In route order; `stretch`/`index` point into `stretches[].points`. */
  coursePoints: WatchCoursePoint[];
  stats: {
    inputPoints: number;
    outputPoints: number;
    /** The worst over all stretches: "accurate to within N m of the Tracknotes track". */
    maxErrorM: number;
    toleranceM: number;
    /** Longest step of the *source* slice, m: how coarse the data itself is. */
    longestSourceSegmentM: number;
    /** Source steps over `flagSegmentsOverM`. */
    longSegments: LongSegment[];
    waypointsInRangeByType: Record<string, number>;
    excludedByType: Record<string, number>;
    cappedByType: Record<string, number>;
    /** Course points that could not sit on their own track point (budget too small). */
    coursePointsMoved: number;
    /** Course points still on a file's first track point, which COROS's app does not show (see `liftOffFirstPoint`). */
    coursePointsOnFirstPoint: number;
    /** Course points written on a track point an earlier one of the same file holds ({@link spreadCoursePoints}). */
    coursePointsSharingAPoint: number;
  };
}

/** "Trail ends - Devonport" → "Devonport": a break landing's place, without the words that mark it as one. */
function landingName(name: string): string {
  const match = LANDING_NAME.exec(name);
  return (match ? match[1] : name).trim();
}

const LANDING_NAME = /^Trail (?:ends|resumes)\s*[-–—:]\s*(.+)$/i;

/**
 * The waypoint types that can name the end of a stretch: places a hiker would
 * say they walked from or to. A tap, a tank, a toilet, a mile marker, an
 * unclassified point or a turn-off sits near many ends and names none of them
 * ("GNW b Drinking water→Drinking water"), so an end with only those in reach
 * goes unnamed. A list of what names a place, so a type from someone else's
 * file is left out until it is known.
 */
const END_NAME_TYPES: ReadonlySet<string> = new Set<WaypointType>([
  'town',
  'resupply',
  'accommodation',
  'caravan-park',
  'teahouse',
  'hut',
  'campsite',
  'trailhead',
  'endpoint',
  'road-crossing',
  'inlet-crossing',
  'junction',
  'mountain',
  'beach',
]);

/** The name of the place at each end of each stretch (see {@link WatchRouteStretch.startName}). */
function stretchEndNames(trail: WatchTrail, slice: RouteSlice): { startName?: string; endName?: string }[] {
  const breakStarts = trackBreakStarts(trail);
  type Best = { name: string; off: number; landing: boolean } | null;
  // A landing before any other place; otherwise the nearest, and the first listed of two as near.
  const better = (best: Best, name: string, off: number, landing: boolean): Best =>
    off <= END_NAME_KM && (best === null || (landing && !best.landing) || (landing === best.landing && off < best.off))
      ? { name, off, landing }
      : best;
  const starts: Best[] = slice.stretches.map(() => null);
  const ends: Best[] = slice.stretches.map(() => null);
  if (slice.stretches.length === 0) return [];
  for (const wp of placedWaypoints(trail)) {
    const km = waypointKm(trail, wp);
    if (km < slice.fromKm - END_NAME_KM || km > slice.toKm + END_NAME_KM) continue;
    const home = homeIndex(trail, wp, breakStarts);
    const anchor = anchorIn(slice, km, home);
    if (home !== undefined && breakBetween(home, sourceIndexAt(slice, anchor), breakStarts)) continue;
    const stretch = slice.stretches[anchor.stretch];
    const landing = wp.type === 'gap' && LANDING_NAME.test(wp.name);
    if (!landing && !END_NAME_TYPES.has(wp.type)) continue;
    const name = landingName(wp.name);
    // A place with no name of its own carries its type's label, which names nowhere.
    if (!name || name === waypointTypeLabel(wp.type)) continue;
    starts[anchor.stretch] = better(starts[anchor.stretch], name, Math.abs(km - stretch[0].dist), landing);
    ends[anchor.stretch] = better(ends[anchor.stretch], name, Math.abs(km - stretch[stretch.length - 1].dist), landing);
  }
  return slice.stretches.map((_, s) => {
    // The two landings of a break are one crossing: where only one side has a place in reach
    // (Brooklyn, with nothing at the far wharf), both parts that meet there are named by it.
    const startName = starts[s]?.name ?? ends[s - 1]?.name;
    let endName = ends[s]?.name ?? starts[s + 1]?.name;
    // One place within reach of both ends of a very short stretch names where it starts.
    if (endName !== undefined && endName === startName) endName = undefined;
    return { ...(startName ? { startName } : {}), ...(endName ? { endName } : {}) };
  });
}

/** How many course points sit on a track point that an earlier one of their stretch already holds. */
export function coursePointsSharing(coursePoints: readonly Pick<WatchCoursePoint, 'stretch' | 'index'>[]): number {
  const seen = new Set<string>();
  let sharing = 0;
  for (const cp of coursePoints) {
    const key = `${cp.stretch}:${cp.index}`;
    if (seen.has(key)) sharing++;
    else seen.add(key);
  }
  return sharing;
}

/** Slice, choose course points, simplify to the budget around them, snap, name. */
export function buildWatchRoute(trail: WatchTrail, options: WatchRouteOptions): WatchRoute {
  const slice = sliceRoute(trail, options.fromKm, options.toKm);
  const long = findLongSegments(slice.stretches, options.flagSegmentsOverM ?? Infinity);
  const perStretch = (options.budgetPer ?? 'stretch') === 'stretch';
  const endNames = stretchEndNames(trail, slice);
  // Counted now: a point added to carry a start-point waypoint is not one of the trail's.
  const sourceCounts = slice.stretches.map(stretch => stretch.length);
  const sourcePointCount = slice.pointCount;

  const groups: number[][] = perStretch ? slice.stretches.map((_, s) => [s]) : [slice.stretches.map((_, s) => s)];
  const stretches: WatchRouteStretch[] = [];
  const keptIndices: number[][] = [];
  const chosenAll: CoursePointCandidate[] = [];
  const inRange = typeCounts();
  const excluded = typeCounts();
  const capped = typeCounts();
  const add = (into: Record<string, number>, from: Record<string, number>): void => {
    for (const [key, n] of Object.entries(from)) bump(into, key, n);
  };

  for (const group of groups) {
    if (group.length === 0) continue;
    const choice = chooseCoursePoints(trail, slice, options, new Set(group));
    add(inRange, choice.inRangeByType);
    add(excluded, choice.excludedByType);
    add(capped, choice.cappedByType);
    chosenAll.push(...choice.chosen);
    liftOffFirstPoint(slice, choice.chosen, new Set(group));
    spreadCoursePoints(slice, choice.chosen, new Set(group));
    const pins = mustKeepFor(slice, choice.chosen);
    const result = simplifyToBudget(
      group.map(s => slice.stretches[s]),
      { maxPoints: options.maxTrackPoints, mustKeep: group.map(s => pins[s]), minToleranceM: options.minToleranceM }
    );
    group.forEach((s, g) => {
      const points = result.stretches[g];
      keptIndices[s] = result.keptIndices[g];
      stretches[s] = {
        points,
        fromKm: points[0].dist,
        toKm: points[points.length - 1].dist,
        inputPoints: sourceCounts[s],
        toleranceM: result.toleranceM,
        maxErrorM:
          result.keptIndices[g].length < slice.stretches[s].length
            ? errorOf(slice.stretches[s], result.keptIndices[g])
            : 0,
        longestSourceSegmentM: findLongSegments([slice.stretches[s]], Infinity).longestM,
        ...endNames[s],
        ...(perStretch
          ? {
              waypoints: {
                inRangeByType: choice.inRangeByType,
                excludedByType: choice.excludedByType,
                cappedByType: choice.cappedByType,
              },
            }
          : {}),
      };
    });
  }

  const coursePoints = snapCoursePoints(slice, { stretches: stretches.map(s => s.points), keptIndices }, chosenAll)
    // In the order a watch meets them: spreading can put a later-listed place on an earlier point.
    .map((cp, order) => ({ cp, order }))
    .sort((a, b) => a.cp.stretch - b.cp.stretch || a.cp.index - b.cp.index || a.order - b.order)
    .map(entry => entry.cp);
  const nameLimit = options.pointNameLimit;
  if (nameLimit) {
    for (const cp of coursePoints) cp.shortName = shortenName(cp.name, nameLimit) || cp.shortName;
    // Distinct within what becomes one file: a stretch, or the whole route on one budget.
    for (const group of groups) {
      const inGroup = coursePoints.filter(cp => group.includes(cp.stretch));
      const names = distinctNames(
        inGroup.map(cp => cp.shortName),
        nameLimit
      );
      inGroup.forEach((cp, i) => (cp.shortName = names[i]));
    }
  }

  return {
    fromKm: slice.fromKm,
    toKm: slice.toKm,
    stretches,
    coursePoints,
    stats: {
      inputPoints: sourcePointCount,
      outputPoints: stretches.reduce((sum, s) => sum + s.points.length, 0),
      maxErrorM: stretches.reduce((max, s) => Math.max(max, s.maxErrorM), 0),
      toleranceM: stretches.reduce((max, s) => Math.max(max, s.toleranceM), 0),
      longestSourceSegmentM: long.longestM,
      longSegments: long.segments,
      waypointsInRangeByType: inRange,
      excludedByType: excluded,
      cappedByType: capped,
      coursePointsMoved: coursePoints.filter(cp => cp.snapM > 0).length,
      coursePointsOnFirstPoint: coursePoints.filter(cp => cp.index === 0).length,
      coursePointsSharingAPoint: coursePointsSharing(coursePoints),
    },
  };
}
