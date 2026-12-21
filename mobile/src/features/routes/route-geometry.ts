/**
 * Pure geometry for custom routes.
 *
 * A route is an ordered list of tapped points over a distance-sorted trail
 * track. Two point kinds:
 *   - 'snap'   — sits on the trail, carries the trail `km` at that point;
 *   - 'sketch' — anywhere else, `km` is null.
 *
 * Each point after the first records how the route gets to it (`leg`), as the
 * hiker chose when they tapped it (`route-builder`):
 *   - 'trail'    : an on-trail SPAN. Distance is |kmB − kmA| along the track;
 *                  ascent/descent come from the shared
 *                  `calculateElevationBetween`, direction-corrected so walking
 *                  high-km → low-km reports the real climb.
 *   - 'path'     : along mapped OpenStreetMap paths. The line and its length
 *                  are what the router found when it was drawn
 *                  (`services/path-router`) and are kept with the point.
 *   - 'straight' : a STRAIGHT line, the haversine between the two points.
 * A path or straight leg contributes 0 ascent/descent: nothing is known about
 * the ground's height along it.
 *
 * A point with no `leg` is from a route saved before legs were recorded: snap →
 * snap is a span and anything else straight. A 'trail' leg whose end a re-snap
 * took off the trail is straight too.
 *
 * Everything here is React-/MapLibre-free so the math and the emitted GeoJSON
 * are unit-testable without a device. All distances are kilometres, elevations
 * metres. The track array is whatever the caller draws + snaps against (the
 * guide passes `displayPoints`), so the emitted span polylines line up exactly
 * with the rendered trail line.
 *
 * Route breaks (a ferry, an unbridged river) arrive as `breakStarts`: indices
 * into that same track array of the first point after each break, from
 * `routeBreakStarts`. A span across one climbs nothing over the water and is
 * drawn as two trail lines with a dashed straight crossing between them.
 *
 * Snap km live in two spaces. The track the builder taps and the overlay draws
 * over is direction-applied (km count from the end the hiker walks from), but a
 * saved route stores them NOBO-absolute, as plan stops do, so a route drawn
 * walking one way still marks the same stretch after a direction flip.
 * `routePointsToNobo` converts on save and `routePointsToActive` on the way
 * back to the map and the profile. Routes saved before this rule have no
 * record of the direction they were drawn in; their km are re-derived from
 * their lat/lon on the NOBO track by their first re-snap (below), which puts a
 * route drawn walking SOBO back on its own ground.
 *
 * A snap point's km is only true of the track it was snapped against. A data
 * update that redraws the trail (a re-route, a spur moved to its real fork)
 * shifts every km past the change, so a saved route would mark the wrong
 * stretch. Its stored lat/lon is still right, though: `resnapRoutePoints`
 * snaps each point to the current track again, keyed by `routeTrackKey` so it
 * runs once per change of geometry (see `routes-store`).
 */

import type { Feature, FeatureCollection, LineString, Point } from 'geojson';
import { haversineDistance } from '@lib/distance';
import { pointAtKm } from '@lib/nav-geometry';
import {
  calculateElevationBetween,
  findNearestByDistance,
  NO_BREAK_STARTS,
} from '@lib/track-geometry';
import { sliceAcrossRouteBreaks } from '@lib/route-breaks';
import { toActiveKm, toNoboKm, type PlanDirection } from '@lib/plan-direction';
import { snapToTrail, type SnapPoint } from '@lib/position-on-trail';

/** A track point the route is drawn over. */
export interface RouteTrackPoint {
  lat: number;
  lon: number;
  ele: number;
  /** Cumulative distance along the trail in km. */
  dist: number;
}

/** How a leg is drawn and measured; the builder's three modes. */
export type RouteLegMode = 'trail' | 'path' | 'straight';

/** How the route gets to a point from the one before it. */
export interface RouteLegInput {
  mode: RouteLegMode;
  /** The walked length of a 'path' leg, in km. */
  km?: number;
  /** The line of a 'path' leg, `[lon, lat]`, in the order it is walked. */
  path?: [number, number][];
}

/** One ordered route vertex (matches the persisted `route_points` shape). */
export interface RoutePointInput {
  kind: 'snap' | 'sketch';
  lat: number;
  lon: number;
  /** Trail km for snap points; null for sketch points. */
  km: number | null;
  /** How the route gets here; absent on the first point (see the header). */
  leg?: RouteLegInput;
}

/** A tap within this many metres of the track snaps onto the trail. */
export const SNAP_THRESHOLD_M = 200;

/** A place on the track's line: in segment `index` → `index + 1`, `t` of the way along. */
interface TrackPosition {
  index: number;
  t: number;
  lat: number;
  lon: number;
  km: number;
}

/** The nearest place on segment `index` → `index + 1` to (lat, lon), and how far off it is (metres). */
function nearestInSegment(
  lat: number,
  lon: number,
  track: readonly RouteTrackPoint[],
  index: number,
): TrackPosition & { offM: number } {
  const a = track[index];
  const b = track[index + 1] ?? a;
  const cos = Math.cos((lat * Math.PI) / 180);
  const dx = (b.lon - a.lon) * cos;
  const dy = b.lat - a.lat;
  const lengthSq = dx * dx + dy * dy;
  const along = (lon - a.lon) * cos * dx + (lat - a.lat) * dy;
  const t = lengthSq > 0 ? Math.max(0, Math.min(1, along / lengthSq)) : 0;
  const at = {
    lat: a.lat + t * (b.lat - a.lat),
    lon: a.lon + t * (b.lon - a.lon),
    km: a.dist + t * (b.dist - a.dist),
  };
  return { index, t, ...at, offM: haversineDistance(lat, lon, at.lat, at.lon) };
}

/**
 * Classify a map tap into a route point. A tap within `thresholdM` of the
 * track becomes a 'snap' point at the nearest place on the drawn line, with the
 * km there; a farther tap keeps its raw lat/lon as a 'sketch' point (km null).
 * The place is interpolated between the track's points: on a long trail they
 * are up to a few km apart, so taking the nearer one would move a tap a long
 * way. `breakStarts` keeps a tap off the line across a ferry.
 */
export function classifyTap(
  lat: number,
  lon: number,
  track: RouteTrackPoint[],
  thresholdM: number = SNAP_THRESHOLD_M,
  breakStarts: ReadonlySet<number> = NO_BREAK_STARTS,
): RoutePointInput {
  const snap = snapToTrail(lat, lon, track as unknown as SnapPoint[], undefined, breakStarts);
  if (snap && snap.offTrailMeters <= thresholdM) {
    // At the last point before a break, `index` starts the step across it.
    const at = breakStarts.has(snap.index + 1)
      ? { ...track[snap.index], km: track[snap.index].dist }
      : nearestInSegment(lat, lon, track, snap.index);
    return { kind: 'snap', lat: at.lat, lon: at.lon, km: at.km };
  }
  return { kind: 'sketch', lat, lon, km: null };
}

/**
 * A fingerprint of the track a route is snapped against: changes whenever any
 * point's position, km or height does, and only then. FNV-1a over the rounded values,
 * so it is stable across reads of the same data and needs no crypto.
 */
export function routeTrackKey(track: readonly RouteTrackPoint[]): string {
  let hash = 0x811c9dc5;
  const mix = (text: string) => {
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
  };
  for (const p of track) {
    mix(p.lat.toFixed(6));
    mix(p.lon.toFixed(6));
    mix(p.dist.toFixed(4));
    // The stored ascent and descent come from the heights.
    mix(p.ele.toFixed(1));
  }
  return `${track.length}:${(hash >>> 0).toString(16)}`;
}

/** Km moves smaller than this are floating-point noise, not a moved point. */
const RESNAP_EPSILON_KM = 1e-6;

/** A stored snap point this close to the track at its own km is still on it (metres). */
const RESNAP_SAME_PLACE_M = 1;
/** Positions closer than this are the same one, give or take rounding (metres). */
const RESNAP_EPSILON_M = 0.01;

/** What `resnapRoutePoints` did to a route. */
export interface ResnapResult<P extends RoutePointInput> {
  points: P[];
  /** True when any point moved or changed kind. */
  changed: boolean;
  /** Snap points no longer within the snap threshold of the track (now sketch). */
  offTrail: number;
}

/**
 * Snap a saved route's on-trail points to `track` again, from their stored
 * lat/lon: each gets the km of the place it lands on now, the same rule a
 * tap gets (`classifyTap`). A point the track no longer passes becomes a
 * sketch point where it was, so the route still goes there, in a straight
 * line, and the caller can say so. Sketch points are the hiker's own off-trail
 * taps and are left alone. On an unchanged track every point comes back as the
 * same object.
 *
 * Where the track passes a place twice (an out-and-back), a snap by position
 * alone lands on whichever pass comes first. So a point still at the place
 * its stored km names is kept as it is, and any other takes, of the passes at
 * the place it snaps to, the one nearest its stored km moved by the shift seen
 * at the nearest point of the route the track passes only once: the leg it
 * was drawn on, even when the update moved the km by about as much as the
 * legs are apart.
 *
 * Pass the track the km are stored on (the NOBO one: saved routes are
 * NOBO-absolute), so the new km need no conversion.
 */
export function resnapRoutePoints<P extends RoutePointInput>(
  points: readonly P[],
  track: RouteTrackPoint[],
  thresholdM: number = SNAP_THRESHOLD_M,
  breakStarts: ReadonlySet<number> = NO_BREAK_STARTS,
): ResnapResult<P> {
  // First pass: where each snap point lands now, and on which passes.
  type Landing =
    | { kind: 'kept' }
    | { kind: 'gone' }
    | { kind: 'snapped'; lat: number; lon: number; passes: number[] };
  const landings: (Landing | null)[] = points.map((p) => {
    if (!isSnap(p)) return null;
    const storedKm = p.km as number;
    const lastKm = track[track.length - 1]?.dist ?? 0;
    const atKm = storedKm <= lastKm + RESNAP_EPSILON_KM ? pointAtKm(track, storedKm) : null;
    if (atKm && haversineDistance(atKm.lat, atKm.lon, p.lat, p.lon) <= RESNAP_SAME_PLACE_M) {
      return { kind: 'kept' };
    }
    const snapped = classifyTap(p.lat, p.lon, track, thresholdM, breakStarts);
    if (snapped.kind === 'sketch') return { kind: 'gone' };
    return {
      kind: 'snapped',
      lat: snapped.lat,
      lon: snapped.lon,
      passes: passesAt(track, snapped, breakStarts),
    };
  });

  // How far the km moved under each point the track passes only once (or
  // where it was kept): the shift to expect at an ambiguous point next to it.
  const shifts: (number | null)[] = landings.map((landing, i) => {
    if (landing?.kind === 'kept') return 0;
    if (landing?.kind === 'snapped' && landing.passes.length === 1) {
      return landing.passes[0] - (points[i].km as number);
    }
    return null;
  });
  const nearestShift = (i: number): number => {
    for (let d = 1; d < points.length; d++) {
      const before = shifts[i - d];
      if (before != null) return before;
      const after = shifts[i + d];
      if (after != null) return after;
    }
    return 0;
  };

  let changed = false;
  let offTrail = 0;
  const next = points.map((p, i) => {
    const landing = landings[i];
    if (!landing || landing.kind === 'kept') return p;
    if (landing.kind === 'gone') {
      changed = true;
      offTrail++;
      return { ...p, kind: 'sketch' as const, km: null };
    }
    const storedKm = p.km as number;
    // Of the passes at this place, the one where this point's leg is now.
    const expected = storedKm + (shifts[i] ?? nearestShift(i));
    const km = landing.passes.reduce((best, pass) =>
      Math.abs(pass - expected) < Math.abs(best - expected) ? pass : best,
    );
    if (
      Math.abs(km - storedKm) < RESNAP_EPSILON_KM &&
      haversineDistance(landing.lat, landing.lon, p.lat, p.lon) < RESNAP_EPSILON_M
    ) {
      return p;
    }
    changed = true;
    return { ...p, lat: landing.lat, lon: landing.lon, km };
  });
  return { points: changed ? next : (points as P[]), changed, offTrail };
}

/** Passes nearer than this along the trail are one pass, seen from two segments. */
const SAME_PASS_KM = 0.05;

/**
 * The km of every time the track passes `snapped`'s place, in track order: one
 * for most places, more where it walks the same ground twice (an out-and-back).
 */
export function passesAt(
  track: readonly RouteTrackPoint[],
  snapped: RoutePointInput,
  breakStarts: ReadonlySet<number> = NO_BREAK_STARTS,
): number[] {
  const passes: number[] = [];
  let lastSegment = -2;
  for (let i = 0; i + 1 < track.length; i++) {
    if (breakStarts.has(i + 1)) continue;
    const near = nearestInSegment(snapped.lat, snapped.lon, track, i);
    if (near.offM > RESNAP_SAME_PLACE_M) continue;
    // Consecutive segments share a vertex, so both are at a place on it.
    const known = passes[passes.length - 1];
    if (lastSegment === i - 1 && near.km - known < SAME_PASS_KM) {
      lastSegment = i;
      continue;
    }
    passes.push(near.km);
    lastSegment = i;
  }
  return passes.length > 0 ? passes : [snapped.km as number];
}

/**
 * Mirror every snap km through `convert`; sketch points (km null) and a NOBO
 * walk (the identity) pass through untouched, and the latter hands back the
 * same array so memoised overlays do not rebuild for nothing.
 */
function mapRouteKm<P extends RoutePointInput>(
  points: readonly P[],
  direction: PlanDirection,
  convert: (km: number) => number,
): P[] {
  if (direction === 'NOBO') return points as P[];
  return points.map((p) => (p.km == null ? p : { ...p, km: convert(p.km) }));
}

/** Direction-applied route points (as tapped) → NOBO-absolute, for saving. */
export function routePointsToNobo<P extends RoutePointInput>(
  points: readonly P[],
  direction: PlanDirection,
  totalKm: number,
): P[] {
  return mapRouteKm(points, direction, (km) => toNoboKm(km, direction, totalKm));
}

/** Saved (NOBO-absolute) route points → the active direction, for drawing. */
export function routePointsToActive<P extends RoutePointInput>(
  points: readonly P[],
  direction: PlanDirection,
  totalKm: number,
): P[] {
  return mapRouteKm(points, direction, (km) => toActiveKm(km, direction, totalKm));
}

/** Whether a route point sits on the trail (drives snap→snap span legs). */
function isSnap(p: RoutePointInput): boolean {
  return p.kind === 'snap' && p.km != null;
}

/** Metrics + shape for one leg between two consecutive route points. */
export interface RouteLeg {
  /** Index of the leg's start point in the route's point list. */
  fromIndex: number;
  toIndex: number;
  mode: RouteLegMode;
  /** A straight line between the points, not anything on the ground. */
  straight: boolean;
  distanceKm: number;
  ascentM: number;
  descentM: number;
  /** On-trail span range (present only for 'trail' legs), lo → hi km. */
  startKm?: number;
  endKm?: number;
}

/** Haversine distance between two vertices, in km. */
function legHaversineKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  return haversineDistance(a.lat, a.lon, b.lat, b.lon) / 1000;
}

/** How the leg arriving at `to` is drawn (the rules in the header). */
function legMode(from: RoutePointInput, to: RoutePointInput): RouteLegMode {
  const chosen = to.leg?.mode ?? 'trail';
  if (chosen === 'trail') return isSnap(from) && isSnap(to) ? 'trail' : 'straight';
  if (chosen === 'path') return to.leg?.path && to.leg.km != null ? 'path' : 'straight';
  return 'straight';
}

/**
 * A trail leg shorter than this is measured along its drawn line as well. The
 * app's track km are rounded to 0.1 km, which is the whole of a short leg.
 */
const SHORT_LEG_KM = 0.5;

/** Total length of `[lon, lat]` lines, in km. */
function linesKm(lines: readonly number[][][]): number {
  let metres = 0;
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      metres += haversineDistance(line[i - 1][1], line[i - 1][0], line[i][1], line[i][0]);
    }
  }
  return metres / 1000;
}

/**
 * Derive the ordered legs of a route: 'trail' legs measured along the track
 * (with direction-corrected ascent/descent), 'path' legs by the length found
 * for them, straight ones as the crow flies; the last two with no elevation.
 */
export function computeRouteLegs(
  points: RoutePointInput[],
  track: RouteTrackPoint[],
  breakStarts: ReadonlySet<number> = NO_BREAK_STARTS,
): RouteLeg[] {
  const legs: RouteLeg[] = [];
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1];
    const to = points[i];
    const mode = legMode(from, to);

    if (mode === 'trail') {
      const kmA = from.km as number;
      const kmB = to.km as number;
      const lo = Math.min(kmA, kmB);
      const hi = Math.max(kmA, kmB);
      const { gain, loss } = calculateElevationBetween(lo, hi, track, breakStarts);
      // calculateElevationBetween accumulates low→high; a leg walked high→low
      // swaps climb and descent.
      const ascending = kmB >= kmA;
      let distanceKm = hi - lo;
      if (distanceKm < SHORT_LEG_KM) {
        distanceKm = Math.max(distanceKm, linesKm(trailPieces(from, to, track, breakStarts)));
      }
      legs.push({
        fromIndex: i - 1,
        toIndex: i,
        mode,
        straight: false,
        distanceKm,
        ascentM: ascending ? gain : loss,
        descentM: ascending ? loss : gain,
        startKm: lo,
        endKm: hi,
      });
    } else {
      legs.push({
        fromIndex: i - 1,
        toIndex: i,
        mode,
        straight: mode === 'straight',
        distanceKm: mode === 'path' ? (to.leg?.km as number) : legHaversineKm(from, to),
        ascentM: 0,
        descentM: 0,
      });
    }
  }
  return legs;
}

/** Where a snap point is on the track: of the segments at its km, the one it lies on. */
function locate(
  track: readonly RouteTrackPoint[],
  p: RoutePointInput,
  breakStarts: ReadonlySet<number>,
): TrackPosition {
  const km = p.km as number;
  let i = findNearestByDistance(track as RouteTrackPoint[], km);
  // Several points can share a km (it is rounded, and a break adds none).
  while (i > 0 && track[i - 1].dist >= km - RESNAP_EPSILON_KM) i--;
  let best = nearestInSegment(p.lat, p.lon, track, Math.max(0, i - 1));
  for (; i < track.length && track[i].dist <= km + RESNAP_EPSILON_KM; i++) {
    if (breakStarts.has(i + 1)) continue;
    const near = nearestInSegment(p.lat, p.lon, track, i);
    if (near.offM < best.offM) best = near;
  }
  return best;
}

/**
 * The `[lon, lat]` lines a trail leg follows, lower km first: one per stretch
 * between route breaks, starting and ending at the leg's own two points.
 */
function trailPieces(
  from: RoutePointInput,
  to: RoutePointInput,
  track: readonly RouteTrackPoint[],
  breakStarts: ReadonlySet<number>,
): number[][][] {
  let start = locate(track, from, breakStarts);
  let end = locate(track, to, breakStarts);
  if (start.index + start.t > end.index + end.t) [start, end] = [end, start];
  const coord = (p: { lat: number; lon: number }) => [p.lon, p.lat];
  // The track's own points strictly between the two.
  const first = start.index + 1;
  const last = end.t > 0 ? end.index : end.index - 1;
  const pieces =
    first <= last
      ? sliceAcrossRouteBreaks(track, first, last, breakStarts).map((piece) => piece.map(coord))
      : [[]];
  // An end just the other side of a break from the points next to it is a
  // stretch of its own.
  if (breakStarts.has(first)) pieces.unshift([]);
  if (end.t === 0 && end.index !== first && breakStarts.has(end.index)) pieces.push([]);
  pieces[0].unshift(coord(start));
  pieces[pieces.length - 1].push(coord(end));
  return pieces.map((piece) =>
    piece.filter((c, i) => i === 0 || c[0] !== piece[i - 1][0] || c[1] !== piece[i - 1][1]),
  );
}

/** Denormalized route stats (stored on the route row at save time). */
export interface RouteStats {
  totalKm: number;
  ascentM: number;
  descentM: number;
}

/** Sum a route's legs into total distance + ascent + descent. */
export function computeRouteStats(
  points: RoutePointInput[],
  track: RouteTrackPoint[],
  breakStarts: ReadonlySet<number> = NO_BREAK_STARTS,
): RouteStats {
  const legs = computeRouteLegs(points, track, breakStarts);
  let totalKm = 0;
  let ascentM = 0;
  let descentM = 0;
  for (const leg of legs) {
    totalKm += leg.distanceKm;
    ascentM += leg.ascentM;
    descentM += leg.descentM;
  }
  return { totalKm, ascentM, descentM };
}

/**
 * On-trail km ranges of a route, for the elevation-profile highlight bands.
 * Path and straight legs contribute nothing — only trail spans are highlighted.
 */
export function routeHighlightRanges(
  points: RoutePointInput[],
  track: RouteTrackPoint[],
): { startKm: number; endKm: number }[] {
  return computeRouteLegs(points, track)
    .filter((leg) => leg.mode === 'trail')
    .map((leg) => ({ startKm: leg.startKm as number, endKm: leg.endKm as number }));
}

export interface RouteOverlayOptions {
  /** Also emit a Point feature per vertex (used for the live builder). */
  includeVertices?: boolean;
  /** Label each vertex after the first with the distance to it, worded by this. */
  distanceLabel?: (km: number) => string;
  /** Route breaks in `track`, from `routeBreakStarts(breaks, 'displayPoints')`. */
  breakStarts?: ReadonlySet<number>;
}

/**
 * Map-overlay GeoJSON for a route:
 *   - trail legs emit the track between their two points as a LineString
 *     (`straight: false`) so the overlay hugs the trail — one per stretch when
 *     the span crosses a route break, joined by a `straight: true` crossing,
 *     so a ferry is never drawn as trail;
 *   - path legs emit the line found for them (`straight: false`);
 *   - straight legs emit a 2-point LineString (`straight: true`) the map draws
 *     dashed, so it is never read as something to walk along;
 *   - with `includeVertices`, each route point is emitted as a Point feature
 *     (`kind`, `label` and `order` properties) for the builder's tapped-dot markers.
 *
 * Mixed geometry in one collection is intentional: the map filters layers by
 * `['geometry-type']` so lines and vertices paint from one GeoJSONSource.
 */
export function buildRouteOverlayGeoJSON(
  points: RoutePointInput[],
  track: RouteTrackPoint[],
  options: RouteOverlayOptions = {},
): FeatureCollection {
  const features: Feature[] = [];
  const breakStarts = options.breakStarts ?? NO_BREAK_STARTS;
  const legs = computeRouteLegs(points, track, breakStarts);

  for (const leg of legs) {
    const from = points[leg.fromIndex];
    const to = points[leg.toIndex];
    const ends = [
      [from.lon, from.lat],
      [to.lon, to.lat],
    ];

    if (leg.mode === 'trail') {
      const pieces = trailPieces(from, to, track, breakStarts);
      pieces.forEach((piece, k) => {
        if (k > 0) {
          const before = pieces[k - 1];
          features.push(lineFeature([before[before.length - 1], piece[0]], true));
        }
        if (piece.length >= 2) features.push(lineFeature(piece, false));
      });
    } else if (leg.mode === 'path') {
      // From and to the points themselves: a re-snap can have moved them.
      features.push(lineFeature([ends[0], ...(to.leg?.path ?? []), ends[1]], false));
    } else {
      features.push(lineFeature(ends, true));
    }
  }

  if (options.includeVertices) {
    let km = 0;
    points.forEach((p, i) => {
      if (i > 0) km += legs[i - 1].distanceKm;
      features.push(vertexFeature(p, i > 0 ? (options.distanceLabel?.(km) ?? '') : '', i));
    });
  }

  return { type: 'FeatureCollection', features };
}

function lineFeature(coordinates: number[][], straight: boolean): Feature<LineString> {
  return {
    type: 'Feature',
    geometry: { type: 'LineString', coordinates },
    properties: { straight },
  };
}

function vertexFeature(p: RoutePointInput, label: string, order: number): Feature<Point> {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
    properties: { kind: p.kind, label, order },
  };
}
