/**
 * What the waypoint list knows about the ground *between* its rows: the shape
 * of a stretch, the distance and climb from one place to another, and the next
 * water, food and bed after a place.
 *
 * Shared by the web trail page and the phone's List pane, so "next water" and
 * "from here" say the same thing on both. Everything here is measured, never
 * judged: whether a stretch is long is the hiker's call.
 *
 * Platform-neutral: no DOM, no React.
 */

import { isOvernightWaypoint } from './plan-editor';
import { NO_BREAK_STARTS } from './track-geometry';
import { isWaterPlace, type RecordedWater, type WaterPointRecord } from './recorded-water';
import { isResupplyWaypoint } from './waypoint-taxonomy';

/** The waypoint fields read here (structural, so any platform's shape fits). */
export interface LegWaypoint {
  name?: string;
  type?: string;
  recordedWater?: RecordedWater;
  waterRecord?: WaterPointRecord;
  /** Cumulative km, climb and descent from the start, in the direction shown. */
  totalDistance?: number;
  totalAscent?: number;
  totalDescent?: number;
}

/** The track fields read here. Points are in km order. */
export interface LegTrackPoint {
  dist: number;
  ele: number;
}

// === From one place to another ===

/** The walk between two places on the route, in the direction the trail is shown. */
export interface Section<W> {
  /** The place reached first, whichever was asked for first. */
  from: W;
  to: W;
  km: number;
  /** Metres; null when either end carries no cumulative figure. */
  ascent: number | null;
  descent: number | null;
}

function delta(to: number | undefined, from: number | undefined): number | null {
  return to == null || from == null ? null : Math.max(0, to - from);
}

/**
 * Distance and climb between two waypoints, in walking order. Exact, as the
 * cumulative figures were measured along the full track. Null when either has
 * no km, so a caller cannot print a figure for a place that is not on the route.
 */
export function sectionBetween<W extends LegWaypoint>(a: W, b: W): Section<W> | null {
  if (a.totalDistance == null || b.totalDistance == null) return null;
  const [from, to] = a.totalDistance <= b.totalDistance ? [a, b] : [b, a];
  return {
    from,
    to,
    km: to.totalDistance! - from.totalDistance!,
    ascent: delta(to.totalAscent, from.totalAscent),
    descent: delta(to.totalDescent, from.totalDescent),
  };
}

// === What comes next ===

/** The three things a hiker looks ahead for. */
export type NextNeed = 'water' | 'resupply' | 'sleep';

export const NEXT_NEEDS: readonly NextNeed[] = ['water', 'resupply', 'sleep'];

export const NEXT_NEED_LABELS: Record<NextNeed, string> = {
  water: 'Next water',
  resupply: 'Next food & resupply',
  sleep: 'Next camp, hut or town',
};

/**
 * Whether a place meets a need, by the planner's own predicates. So a
 * `water-access` turn-off is never water and a turn-off is never a bed.
 */
export function meetsNeed(place: Pick<LegWaypoint, 'type' | 'recordedWater' | 'waterRecord'>, need: NextNeed): boolean {
  if (need === 'water') return isWaterPlace(place);
  if (need === 'resupply') return isResupplyWaypoint(place.type);
  return isOvernightWaypoint(place.type);
}

/** The same needs, for a place level with the one asked about. */
export const LEVEL_NEED_LABELS: Record<NextNeed, string> = {
  water: 'Water at the same km',
  resupply: 'Food & resupply at the same km',
  sleep: 'Camp, hut or town at the same km',
};

/** The same needs, for a place that is nearer behind than ahead. */
export const BEHIND_NEED_LABELS: Record<NextNeed, string> = {
  water: 'Water behind',
  resupply: 'Food & resupply behind',
  sleep: 'Camp, hut or town behind',
};

/** A place and how far it is, either way. */
export interface PlaceAt<W> {
  waypoint: W;
  /** Index into the array handed in. */
  index: number;
  km: number;
}

export interface NextPlace<W> {
  need: NextNeed;
  /** A place at the same km, its `km` 0; null with none. */
  level: PlaceAt<W> | null;
  /** The first place further on; null with none. */
  next: PlaceAt<W> | null;
  /** The last place before it, when that is nearer than `next` and nothing is level; else null. */
  behind: PlaceAt<W> | null;
}

/**
 * The first place past `index` for each need, by km rather than array order,
 * and one level with it, whichever way the two are listed (a tank at the hut).
 * Both, since someone filling up at the tank wants to know how far the next one
 * is. The place itself is left out: its own row already says what it is.
 *
 * Trail data often has a camp's tank a few metres before the camp, so a nearer
 * place behind is given too. It comes with its distance, so that what counts as
 * "at the camp" is for the hiker to say.
 */
export function nextPlaces<W extends LegWaypoint>(waypoints: readonly W[], index: number): NextPlace<W>[] {
  const here = waypoints[index]?.totalDistance;
  return NEXT_NEEDS.map(need => {
    let level: PlaceAt<W> | null = null;
    let next: PlaceAt<W> | null = null;
    let behind: PlaceAt<W> | null = null;
    if (here != null) {
      for (const [i, waypoint] of waypoints.entries()) {
        if (i === index || waypoint.totalDistance == null || !meetsNeed(waypoint, need)) continue;
        const km = waypoint.totalDistance - here;
        if (km === 0) level ??= { waypoint, index: i, km };
        else if (km > 0) {
          if (!next || km < next.km) next = { waypoint, index: i, km };
        } else if (!behind || -km < behind.km) behind = { waypoint, index: i, km: -km };
      }
    }
    return { need, next, level, behind: behind && !level && (!next || behind.km < next.km) ? behind : null };
  });
}

// === The shape of a stretch ===

/** One sample of a stretch: `x` runs 0..1 along it. */
export interface ShapePoint {
  x: number;
  ele: number;
}

/** First index whose km is at or past `km`. */
function lowerBound(points: readonly LegTrackPoint[], km: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].dist < km) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The elevation shape of `startKm`..`endKm`, thinned to at most about
 * `2 * bins` samples by keeping each bin's lowest and highest point (in the
 * order they are walked), so a pass between two camps never disappears.
 *
 * One array per unbroken stretch: `breakStarts` (`routeBreakStarts`, for the
 * same array as `points`) cuts it at a ferry or an unbridged river, which is
 * not ground to draw. The ends are interpolated, so a short leg between two
 * sparse track points still has a slope.
 */
export function stretchShape(
  points: readonly LegTrackPoint[],
  startKm: number,
  endKm: number,
  bins: number,
  breakStarts: ReadonlySet<number> = NO_BREAK_STARTS
): ShapePoint[][] {
  const span = endKm - startKm;
  if (points.length === 0 || !(span > 0) || bins < 1) return [];

  const eleAt = (km: number, next: number): number | null => {
    const b = points[next];
    const a = points[next - 1];
    if (!b) return a ? a.ele : null;
    if (!a || b.dist === km || breakStarts.has(next)) return b.dist === km || !a ? b.ele : null;
    const t = b.dist === a.dist ? 1 : (km - a.dist) / (b.dist - a.dist);
    return a.ele + (b.ele - a.ele) * t;
  };

  const first = lowerBound(points, startKm);
  const last = lowerBound(points, endKm);
  const stretches: ShapePoint[][] = [];
  let current: ShapePoint[] = [];
  let bin = -1;
  let low: ShapePoint | null = null;
  let high: ShapePoint | null = null;

  const flushBin = () => {
    if (low && high) current.push(...(low === high ? [low] : low.x <= high.x ? [low, high] : [high, low]));
    low = high = null;
  };
  const flushStretch = () => {
    flushBin();
    if (current.length > 1) stretches.push(current);
    current = [];
    bin = -1;
  };

  const startEle = eleAt(startKm, first);
  if (startEle != null) current.push({ x: 0, ele: startEle });
  for (let i = first; i < last; i++) {
    if (i > first && breakStarts.has(i)) flushStretch();
    const point = { x: (points[i].dist - startKm) / span, ele: points[i].ele };
    const nextBin = Math.min(bins - 1, Math.floor(point.x * bins));
    if (nextBin !== bin) flushBin();
    bin = nextBin;
    if (!low || point.ele < (low as ShapePoint).ele) low = point;
    if (!high || point.ele > (high as ShapePoint).ele) high = point;
  }
  flushBin();
  if (breakStarts.has(last)) flushStretch();
  const endEle = eleAt(endKm, last);
  if (endEle != null) current.push({ x: 1, ele: endEle });
  flushStretch();
  return stretches;
}
