/**
 * The phone's full-resolution track file (`<id>.track.json`).
 *
 * The app's copy of a trail is thinned to about 5,000 main-route points
 * (`scripts/build-mobile-trails.ts`): 1.1 points per km on the CDT, which is
 * fine for a map line and an elevation profile and far too coarse for a file a
 * watch navigates by. This file carries what the thinning dropped, and nothing
 * else: every main-route point, every alternate's and side trip's points, and
 * the indices into those arrays (route breaks, waypoints, junctions).
 *
 * It is built from the same web build as the app's trail file
 * (`buildTrackFile`), published beside it (`publish-trail-data.ts`), fetched on
 * demand by the phone and laid over the phone's trail (`withFullTrack`), which
 * gives a trail shaped exactly like the one it was given, so
 * `plannedRouteTrail` and `createReversedTrail` run on it unchanged.
 *
 * Points are flat number arrays, not one array or object per point: a third
 * smaller as JSON, and one allocation to parse rather than 70,000.
 *
 * RN-safe: no DOM, no Node, no crypto.
 */

import { haversineDistance } from './distance';
import { findNearestByDistance, hasCumulativeElevation, type ElevationPoint } from './track-geometry';

/** The shape version of the file. A reader refuses any other. */
export const TRACK_FILE_FORMAT = 1;

/** Numbers per main-route point in `points`: lat, lon, ele, dist. */
const MAIN_STRIDE = 4;
/** Numbers per variant point: lat, lon, ele. */
const VARIANT_STRIDE = 3;

/**
 * How far the last full-resolution point's km may sit from the phone trail's
 * `totalDistance` (rounded to 0.1 km by the mobile build) and still be the
 * same route.
 */
const TOTAL_DISTANCE_TOLERANCE_KM = 0.1;

/** An alternate, side trip or terminus, in the trail's own order. */
export interface TrackFileVariant {
  /** The variant's name, to check the file is laid over the trail it was built from. */
  name: string;
  /** Flat `lat, lon, ele` per point (6 decimals, 0.1 m). */
  points: number[];
  /** Index into the main-route points of the branch point, when the variant has one. */
  startTrackIndex?: number;
  /** Index into the main-route points of the rejoin, when the variant has one. */
  endTrackIndex?: number;
  /** `variantTrackIndex` of each of the variant's waypoints, in their order. Absent with none. */
  waypointIndices?: number[];
}

export interface TrailTrackFile {
  format: number;
  /** The trail id (`config.id`). */
  id: string;
  /** Flat `lat, lon, ele, dist` per main-route point (6 decimals, 0.1 m, km to 0.1 m). */
  points: number[];
  /** Index of the first point after each route break, in `track.breaks` order. Absent with none. */
  breaks?: number[];
  /** `trackIndex` of each main-route waypoint, in `waypoints` order. */
  waypointIndices: number[];
  /**
   * The id of each of those waypoints, in the same order: what a reader matches
   * its own waypoints against, since the phone's list also holds waypoints the
   * build never saw (the hiker's own, placed among the curated ones).
   */
  waypointIds: string[];
  alternates: TrackFileVariant[];
  sideTrips: TrackFileVariant[];
}

// ---------------------------------------------------------------------------
// Building (the build script, from the web build's trail)
// ---------------------------------------------------------------------------

interface SourceVariant {
  name?: unknown;
  points?: ReadonlyArray<{ lat: number; lon: number; ele: number }>;
  startTrackIndex?: unknown;
  endTrackIndex?: unknown;
  waypoints?: unknown;
}

/** What `buildTrackFile` reads of a built trail: the generated web JSON fits. */
export interface TrackFileSource {
  track: {
    points: ReadonlyArray<{ lat: number; lon: number; ele: number; dist: number }>;
    breaks?: ReadonlyArray<{ index: number }>;
  };
  waypoints: ReadonlyArray<{ id?: unknown; trackIndex?: unknown }>;
  alternates?: ReadonlyArray<SourceVariant>;
  sideTrips?: ReadonlyArray<SourceVariant>;
}

const round = (value: number, factor: number): number => Math.round(value * factor) / factor;

function indexOrThrow(value: unknown, length: number, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= length) {
    throw new Error(`${what} is ${JSON.stringify(value)}, not an index into ${length} points`);
  }
  return value;
}

function buildVariant(variant: SourceVariant, mainLength: number, what: string): TrackFileVariant {
  if (typeof variant.name !== 'string') throw new Error(`${what} has no name`);
  const source = variant.points ?? [];
  const points: number[] = [];
  for (const p of source) points.push(round(p.lat, 1e6), round(p.lon, 1e6), round(p.ele, 10));
  const out: TrackFileVariant = { name: variant.name, points };
  if (variant.startTrackIndex !== undefined) {
    out.startTrackIndex = indexOrThrow(variant.startTrackIndex, mainLength, `${what} startTrackIndex`);
  }
  if (variant.endTrackIndex !== undefined) {
    out.endTrackIndex = indexOrThrow(variant.endTrackIndex, mainLength, `${what} endTrackIndex`);
  }
  if (Array.isArray(variant.waypoints) && variant.waypoints.length > 0) {
    out.waypointIndices = (variant.waypoints as Array<{ variantTrackIndex?: unknown }>).map((wp, i) =>
      indexOrThrow(wp?.variantTrackIndex, source.length, `${what} waypoint ${i} variantTrackIndex`)
    );
  }
  return out;
}

/**
 * The track file for a built trail (the web build's `public/data/generated/<id>.json`).
 *
 * Throws when an index the trail carries does not point into its own points,
 * or a waypoint has no id: a file built from that would put a waypoint on the
 * wrong vertex without a word, so the build stops instead.
 */
export function buildTrackFile(id: string, trail: TrackFileSource): TrailTrackFile {
  const main = trail.track.points;
  const points: number[] = [];
  for (const p of main) points.push(round(p.lat, 1e6), round(p.lon, 1e6), round(p.ele, 10), round(p.dist, 1e4));
  const breaks = (trail.track.breaks ?? []).map((b, i) => indexOrThrow(b.index, main.length, `${id}: break ${i}`));
  return {
    format: TRACK_FILE_FORMAT,
    id,
    points,
    ...(breaks.length > 0 ? { breaks } : {}),
    waypointIndices: trail.waypoints.map((wp, i) =>
      indexOrThrow(wp.trackIndex, main.length, `${id}: waypoint ${i} trackIndex`)
    ),
    waypointIds: trail.waypoints.map((wp, i) => {
      if (typeof wp.id !== 'string' || wp.id === '') throw new Error(`${id}: waypoint ${i} has no id`);
      return wp.id;
    }),
    alternates: (trail.alternates ?? []).map((v, i) => buildVariant(v, main.length, `${id}: alternate ${i}`)),
    sideTrips: (trail.sideTrips ?? []).map((v, i) => buildVariant(v, main.length, `${id}: side trip ${i}`)),
  };
}

// ---------------------------------------------------------------------------
// Reading (the phone, from a downloaded file)
// ---------------------------------------------------------------------------

function isNumberArray(value: unknown, stride: number): value is number[] {
  if (!Array.isArray(value) || value.length % stride !== 0) return false;
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== 'number' || !Number.isFinite(value[i])) return false;
  }
  return true;
}

function isIndexArray(value: unknown, length: number): value is number[] {
  return Array.isArray(value) && value.every(i => Number.isInteger(i) && i >= 0 && i < length);
}

function isOptionalIndex(value: unknown, length: number): boolean {
  return value === undefined || (Number.isInteger(value) && (value as number) >= 0 && (value as number) < length);
}

function isVariant(raw: unknown, mainLength: number): raw is TrackFileVariant {
  if (!raw || typeof raw !== 'object') return false;
  const v = raw as Record<string, unknown>;
  if (typeof v.name !== 'string' || !isNumberArray(v.points, VARIANT_STRIDE)) return false;
  if (!isOptionalIndex(v.startTrackIndex, mainLength) || !isOptionalIndex(v.endTrackIndex, mainLength)) return false;
  return v.waypointIndices === undefined || isIndexArray(v.waypointIndices, v.points.length / VARIANT_STRIDE);
}

/**
 * A downloaded track file, checked: this format, this trail, and every index
 * inside the array it points into. Null for anything else, so a reader never
 * indexes past the end of a file it half understood.
 */
export function parseTrackFile(raw: unknown, id: string): TrailTrackFile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const f = raw as Record<string, unknown>;
  if (f.format !== TRACK_FILE_FORMAT || f.id !== id) return null;
  if (!isNumberArray(f.points, MAIN_STRIDE) || f.points.length < 2 * MAIN_STRIDE) return null;
  const length = f.points.length / MAIN_STRIDE;
  if (f.breaks !== undefined && !isIndexArray(f.breaks, length)) return null;
  if (!isIndexArray(f.waypointIndices, length)) return null;
  if (!Array.isArray(f.waypointIds) || f.waypointIds.length !== f.waypointIndices.length) return null;
  if (!f.waypointIds.every(wpId => typeof wpId === 'string')) return null;
  if (!Array.isArray(f.alternates) || !f.alternates.every(v => isVariant(v, length))) return null;
  if (!Array.isArray(f.sideTrips) || !f.sideTrips.every(v => isVariant(v, length))) return null;
  return raw as TrailTrackFile;
}

// ---------------------------------------------------------------------------
// Laying the file over the phone's trail
// ---------------------------------------------------------------------------

interface ThinVariant {
  name?: string;
  points?: unknown[];
  waypoints?: unknown[];
}

/** The trail shape `withFullTrack` reads: the phone's `TrailJson` fits. */
export interface ThinTrail {
  config?: { id?: unknown };
  track: {
    points: ReadonlyArray<ElevationPoint & { lat: number; lon: number }>;
    totalDistance: number;
    breaks?: ReadonlyArray<{ index: number }>;
  };
  waypoints?: unknown[];
  alternates?: unknown[];
  sideTrips?: unknown[];
}

function fullVariants(thin: unknown[] | undefined, full: TrackFileVariant[]): unknown[] | null {
  const variants = (thin ?? []) as ThinVariant[];
  if (variants.length !== full.length) return null;
  const out: unknown[] = [];
  for (let i = 0; i < variants.length; i++) {
    const variant = variants[i];
    const file = full[i];
    if (!variant || variant.name !== file.name) return null;
    const waypoints = variant.waypoints ?? [];
    if (waypoints.length !== (file.waypointIndices?.length ?? 0)) return null;
    const points: Array<{ lat: number; lon: number; ele: number }> = [];
    for (let p = 0; p < file.points.length; p += VARIANT_STRIDE) {
      points.push({ lat: file.points[p], lon: file.points[p + 1], ele: file.points[p + 2] });
    }
    // A variant the build left without points stays as it is.
    if (points.length === 0 && (variant.points?.length ?? 0) > 0) return null;
    out.push({
      ...variant,
      ...(points.length > 0 ? { points } : {}),
      ...(file.startTrackIndex === undefined ? {} : { startTrackIndex: file.startTrackIndex }),
      ...(file.endTrackIndex === undefined ? {} : { endTrackIndex: file.endTrackIndex }),
      ...(variant.waypoints
        ? {
            waypoints: waypoints.map((wp, w) => ({
              ...(wp as object),
              variantTrackIndex: file.waypointIndices![w],
            })),
          }
        : {}),
    });
  }
  return out;
}

/** What is read of a waypoint the file does not know. */
interface PlacedWaypoint {
  id?: unknown;
  totalDistance?: unknown;
  lat?: unknown;
  lon?: unknown;
}

interface FullPoint extends ElevationPoint {
  lat: number;
  lon: number;
}

/**
 * Write the running climb of `thin` onto `full` (both ascending by km), by km
 * between the two thin points either side. Each pass of a route break's shared
 * km reads the same figure: the crossing is not climbed. Does nothing for a
 * trail without the pair, whose steps are summed as they always were.
 */
function carryClimb(full: FullPoint[], thin: readonly ElevationPoint[]): void {
  if (thin.length === 0 || !thin.every(hasCumulativeElevation)) return;
  let at = 0;
  for (const point of full) {
    while (at < thin.length - 2 && thin[at + 1].dist < point.dist) at++;
    const a = thin[at];
    const b = thin[Math.min(at + 1, thin.length - 1)];
    const span = b.dist - a.dist;
    const t = span > 0 ? Math.min(Math.max((point.dist - a.dist) / span, 0), 1) : 0;
    point.cumAscent = a.cumAscent! + (b.cumAscent! - a.cumAscent!) * t;
    point.cumDescent = a.cumDescent! + (b.cumDescent! - a.cumDescent!) * t;
  }
}

/**
 * How far (km) a placed waypoint's km can sit from the km of the vertex it
 * stands on: it is measured along the phone's thinned track and rounded to
 * 0.01 km, and the two tracks' point km are rounded differently.
 */
const PLACED_KM_SLACK = 0.06;

/**
 * The vertex for a waypoint at a km of `points` (ascending `dist`): among the
 * vertices within `PLACED_KM_SLACK` of that km and the one either side of
 * them, the one nearest the waypoint's position. With no position, the one
 * nearest in km.
 */
function vertexFor(points: FullPoint[], wp: PlacedWaypoint | undefined): number {
  const km = typeof wp?.totalDistance === 'number' ? wp.totalDistance : 0;
  const nearestKm = findNearestByDistance(points, km);
  const lat = wp?.lat;
  const lon = wp?.lon;
  if (typeof lat !== 'number' || typeof lon !== 'number') return nearestKm;
  // The first vertex for which `past` holds (it holds from there on).
  const firstFrom = (past: (dist: number) => boolean) => {
    let lo = 0;
    let hi = points.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (past(points[mid].dist)) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  const from = Math.max(0, firstFrom(dist => dist >= km - PLACED_KM_SLACK) - 1);
  const to = Math.min(
    points.length - 1,
    firstFrom(dist => dist > km + PLACED_KM_SLACK)
  );
  let best = nearestKm;
  let bestMetres = Infinity;
  for (let i = from; i <= to; i++) {
    const metres = haversineDistance(lat, lon, points[i].lat, points[i].lon);
    if (metres < bestMetres) {
      bestMetres = metres;
      best = i;
    }
  }
  return best;
}

/**
 * The phone's trail with the full-resolution track laid over it: the same
 * object shape, with `track.points`, each variant's `points` and every index
 * into them (`breaks[].index`, `waypoints[].trackIndex`, the variants'
 * junction and waypoint indices) taken from the file. Everything else — the
 * waypoints' km and climb, `displayPoints`, POIs, config — is the phone's own,
 * so the km ladder a plan was made on is unchanged.
 *
 * The full-resolution points take their `cumAscent`/`cumDescent` from the
 * phone's own, in proportion to the km between two of them: the file holds
 * heights only, and summing its steps would count the noise the build left out
 * of a trail's climb (`climb` in `trail.json`), so an export would show another
 * climb than the plan it came from. Their km never passes `track.totalDistance` (the
 * phone's is rounded to 0.1 km), so a reversed copy has no negative km.
 *
 * `trail.waypoints` may hold more than the build's: the phone places the
 * hiker's own waypoints (and other hikers' shared ones) among the curated ones
 * before any screen sees the trail. The file's waypoints are found among them
 * by id, in order, and any other waypoint keeps everything it has and takes
 * the full-resolution vertex at its km: of the vertices either side of that
 * km, the one nearest the waypoint's own position. Km alone does not say
 * which: the two landings of a route break share one km, and a waypoint at
 * one of them belongs on its own shore.
 *
 * Null when the file is not for this copy of the trail: another id, a curated
 * waypoint of the file's missing or out of order, another number of breaks or
 * variants, a variant under another name, or a different length. The caller
 * then exports from the thinned track and says so (`trackFidelity`). `file`
 * must have been through `parseTrackFile`.
 */
export function withFullTrack<T extends ThinTrail>(trail: T, file: TrailTrackFile): T | null {
  if (trail.config?.id !== undefined && trail.config.id !== file.id) return null;
  const length = file.points.length / MAIN_STRIDE;
  const total = trail.track.totalDistance;
  if (Math.abs(file.points[file.points.length - 1] - total) > TOTAL_DISTANCE_TOLERANCE_KM) return null;

  const thinBreaks = trail.track.breaks ?? [];
  const fileBreaks = file.breaks ?? [];
  if (thinBreaks.length !== fileBreaks.length) return null;
  const alternates = fullVariants(trail.alternates, file.alternates);
  const sideTrips = fullVariants(trail.sideTrips, file.sideTrips);
  if (!alternates || !sideTrips) return null;

  const points = new Array<FullPoint>(length);
  for (let i = 0, p = 0; i < length; i++, p += MAIN_STRIDE) {
    points[i] = {
      lat: file.points[p],
      lon: file.points[p + 1],
      ele: file.points[p + 2],
      dist: Math.min(file.points[p + 3], total),
    };
  }
  carryClimb(points, trail.track.points);

  // The file's waypoints, in its order, among the trail's own.
  let next = 0;
  const waypoints = ((trail.waypoints ?? []) as PlacedWaypoint[]).map(wp => {
    if (next < file.waypointIds.length && wp?.id === file.waypointIds[next]) {
      return { ...wp, trackIndex: file.waypointIndices[next++] };
    }
    return { ...wp, trackIndex: vertexFor(points, wp) };
  });
  if (next !== file.waypointIds.length) return null;

  return {
    ...trail,
    track: {
      ...trail.track,
      points,
      ...(trail.track.breaks ? { breaks: thinBreaks.map((b, i) => ({ ...b, index: fileBreaks[i] })) } : {}),
    },
    ...(trail.waypoints ? { waypoints } : {}),
    ...(trail.alternates ? { alternates } : {}),
    ...(trail.sideTrips ? { sideTrips } : {}),
  };
}

// ---------------------------------------------------------------------------
// What a stretch of track is made of
// ---------------------------------------------------------------------------

/** The facts about a stretch of track that an export built from it inherits. */
export interface TrackFidelity {
  /** Track points inside the stretch. */
  points: number;
  /** Length of the stretch, in km. */
  km: number;
  /** The longest part of the stretch with no track point in it, in km. */
  longestGapKm: number;
}

/**
 * How finely `trail`'s track describes the route between two km: the number of
 * points, and the longest run with none. The app shows these when it has to
 * export from its thinned copy ("28 points over 25.0 km, longest gap 11.8 km"),
 * and leaves the judgement to the hiker.
 *
 * The km are along `trail` as given (its own direction and route), clamped to
 * its length. A route break adds no gap: the km does not advance across one.
 */
export function trackFidelity(
  trail: { track: { points: ReadonlyArray<{ dist: number }>; totalDistance: number } },
  fromKm: number,
  toKm: number
): TrackFidelity {
  const total = trail.track.totalDistance;
  const clamp = (km: number): number => Math.min(Math.max(km, 0), total);
  const from = clamp(Math.min(fromKm, toKm));
  const to = clamp(Math.max(fromKm, toKm));
  let count = 0;
  let longest = 0;
  let previous = from;
  for (const point of trail.track.points) {
    if (point.dist < from || point.dist > to) continue;
    count++;
    if (point.dist - previous > longest) longest = point.dist - previous;
    previous = point.dist;
  }
  if (to - previous > longest) longest = to - previous;
  return { points: count, km: to - from, longestGapKm: longest };
}

/** The fidelity as one line, in the hiker's units: "28 points over 25.0 km, longest gap 11.8 km". */
export function describeTrackFidelity(
  fidelity: TrackFidelity,
  formatDistance: (km: number) => string = km => `${km.toFixed(1)} km`
): string {
  const points = fidelity.points === 1 ? '1 point' : `${fidelity.points} points`;
  return `${points} over ${formatDistance(fidelity.km)}, longest gap ${formatDistance(fidelity.longestGapKm)}`;
}
