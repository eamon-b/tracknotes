/**
 * A route as files for a GPS watch: the one entry point the web and the phone
 * call (spec: `plans/watch-export.md`).
 *
 * `exportForWatch` takes a trail, a km range, the figures on the export
 * screen, a format and (for FIT) a pace, and returns one file per continuous
 * stretch of route with the facts the screen shows about each. It composes
 * `watch-route` (slice, budget, course points, names) with the two writers
 * (`watch-gpx`, `fit-course`) and decides nothing of its own:
 *
 * - **What the caller passes.** `trail` is the route as walked — alternates
 *   spliced in (`plannedRouteTrail`) and reversed for SOBO, the web page's
 *   `activeTrail()` and the phone's `usePlanRoute().trail`, exactly what
 *   `planToGpx` is handed. `range` and every plan stop are in that trail's
 *   active route km. Nothing here reverses, splices or reads a stored
 *   (NOBO-absolute) km.
 * - **The hiker's figures are parameters.** Track points, waypoints, name
 *   lengths, the type checklist, ASCII names and the pace are all required
 *   where they apply; `WATCH_PRESETS`, `DEFAULT_EXCLUDED_WAYPOINT_TYPES` and
 *   `WATCH_FORMATS[format].asciiNames` are the initial values a UI shows in
 *   editable fields, never read here on the hiker's behalf.
 * - **A route break is a file boundary.** A range cut by one gives lettered
 *   files (`TA D12a`, `TA D12b`), each with the whole budget; a ferry is never
 *   a line the watch measures.
 * - **Only on-route waypoints become course points**, each on the track point
 *   where the route passes it. `offTrailWaypoints` and POIs are never read, and
 *   a turn-off (`*-access`) never takes the symbol of the place it serves.
 *
 * RN-safe: no DOM, no Node, no `crypto`, no `Date`.
 */

import { buildTimeIndex, hoursBetweenIndexed } from './day-calculator';
import {
  FIT_COURSE_NAME_BYTES,
  FIT_COURSE_POINT_NAME_BYTES,
  encodeFitCourse,
  type FitCourseTiming,
} from './fit-course';
import { haversineDistance } from './distance';
import { planExportFileName } from './plan-export';
import { calculateElevationBetween, type ElevationPoint } from './track-geometry';
import { waypointTypeLabel } from './waypoint-taxonomy';
import { watchGpx } from './watch-gpx';
import {
  buildWatchRoute,
  courseName,
  coursePointsSharing,
  trackBreakStarts,
  type CourseNameParts,
  type KmRange,
  type LongSegment,
  type PlanStopInput,
  type WatchRouteStretch,
  type WatchTrackPoint,
  type WatchTrail,
} from './watch-route';

// ---------------------------------------------------------------------------
// Formats
// ---------------------------------------------------------------------------

export type WatchFormat = 'gpx' | 'fit';

export interface WatchFormatInfo {
  /** What the format's choice reads as on the export screen. */
  label: string;
  extension: WatchFormat;
  /**
   * The type a file travels under: a web download's, and a phone share's. FIT
   * is `application/octet-stream`, not its registered `application/vnd.ant.fit`,
   * which no app on an Android test phone answered under either intent action;
   * octet-stream is what file managers send for a `.fit` and what COROS's
   * filter lists. A browser saves either by the file name.
   */
  mimeType: string;
  /**
   * Whether a phone offers "Open with" for the format. True for GPX, which route apps register for.
   * False for FIT: no app on the Android test phone filters on a FIT type, and the only type left,
   * octet-stream, lists apps that cannot read one (a podcast player, a wallet); COROS picked from that
   * list opened an empty map. A FIT is shared or saved, never opened with a guess.
   */
  openWith: boolean;
  /** The types an Android "Open with" tries, in order; empty when `openWith` is false. */
  viewMimeTypes: readonly string[];
  /** The iOS uniform type identifier, or null to let iOS go by the file's extension. */
  uti: string | null;
  /** The initial value of the "plain ASCII names" option: off for GPX, on for FIT, until a watch shows macrons draw. */
  asciiNames: boolean;
  /** FIT carries a timestamp on every record, so it needs the hiker's pace. */
  needsPace: boolean;
}

/**
 * GPX is the format every brand takes and the default for all of them. FIT is
 * offered for Garmin only, by USB cable (`watch-brands` says which brands take
 * which).
 */
export const WATCH_FORMATS: Record<WatchFormat, WatchFormatInfo> = {
  gpx: {
    label: 'GPX',
    extension: 'gpx',
    mimeType: 'application/gpx+xml',
    openWith: true,
    viewMimeTypes: ['application/gpx+xml', 'application/octet-stream'],
    uti: 'com.topografix.gpx',
    asciiNames: false,
    needsPace: false,
  },
  fit: {
    label: 'Garmin by USB cable (FIT)',
    extension: 'fit',
    mimeType: 'application/octet-stream',
    openWith: false,
    viewMimeTypes: [],
    uti: null,
    asciiNames: true,
    needsPace: true,
  },
};

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

/** The trail as walked (see the note at the top of this file). */
export type WatchExportTrail = WatchTrail;

/** What to export: a km range of the active route, and what to call it. */
export interface WatchExportRange extends KmRange {
  /** The plan day, or the first and last of several, for the course name ("D012", "D12-14"). Only from the hiker's own plan. */
  day?: CourseNameParts['day'];
  /** Where the range starts and ends, by name (`ComputedDay.startName`/`endName`, or two waypoints). */
  fromName?: string;
  toName?: string;
}

/** The export screen's budget fields. A brand's `WATCH_PRESETS` row is their initial value. */
export interface WatchBudget {
  maxTrackPoints: number;
  maxCoursePoints: number;
  courseNameChars: number;
  pointNameChars: number;
}

/**
 * The hiker's pace, which a FIT course states as a time on every point (the
 * watch's ETA and Virtual Partner come from it). There is no default.
 *
 * - `'flat'`: `baseKmh` over every km, whatever the ground.
 * - `'climb'`: the shared day calculator's estimate (`hoursBetweenIndexed`
 *   over the trail's own climb: Naismith with Tranter's descent allowance), so
 *   a plan day's course ends at the time its day card gives, less any walk off
 *   the route. A trail without elevation is timed flat.
 */
export interface WatchPace {
  baseKmh: number;
  model: 'flat' | 'climb';
}

/**
 * How a FIT course of `range` is timed. A range of the hiker's own plan days
 * (`range.day` is set) is timed over the climb, so the course ends at the
 * hours its day cards give; any other range (two waypoints, a resupply leg,
 * the whole trail) has no day card behind it and is timed flat.
 */
export function watchPaceModelFor(range: Pick<WatchExportRange, 'day'>): WatchPace['model'] {
  return range.day ? 'climb' : 'flat';
}

/** The smallest figure each budget field takes; `exportForWatch` throws a `RangeError` for less. */
export const WATCH_BUDGET_MIN: Readonly<Record<keyof WatchBudget, number>> = {
  maxTrackPoints: 2,
  maxCoursePoints: 0,
  courseNameChars: 1,
  pointNameChars: 1,
};

export const WATCH_BUDGET_KEYS = Object.keys(WATCH_BUDGET_MIN) as (keyof WatchBudget)[];

/**
 * The largest figure each budget field takes; `exportForWatch` throws a
 * `RangeError` for more. These are what the formats and this encoder can
 * carry, not a view on what a hiker should choose: ten times the largest
 * route any watch here is known to take, twenty times the most course points,
 * and a name longer than any name field (a FIT string holds 47 bytes). They
 * keep a mistyped or damaged figure from costing minutes or memory.
 */
export const WATCH_BUDGET_MAX: Readonly<Record<keyof WatchBudget, number>> = {
  maxTrackPoints: 100_000,
  maxCoursePoints: 1_000,
  courseNameChars: 64,
  pointNameChars: 64,
};

/** Whether `value` is a figure the budget field `key` can hold: a whole number from its minimum to its maximum. */
export function usableWatchBudget(key: keyof WatchBudget, value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= WATCH_BUDGET_MIN[key] &&
    value <= WATCH_BUDGET_MAX[key]
  );
}

/**
 * The walking speeds a FIT course can be timed at, km/h. Bounds of the
 * encoder, not of a hiker: at the minimum a 10,000 km route still ends well
 * inside a FIT timestamp (uint32 seconds), where a stray `1e-9` would not, and
 * the maximum is under the most a record's speed field (uint16 mm/s, 235 km/h)
 * can hold.
 */
export const WATCH_PACE_MIN_KMH = 0.1;
export const WATCH_PACE_MAX_KMH = 200;

/** Whether `kmh` is a pace `exportForWatch` can time a FIT course at. */
export function usableWatchPace(kmh: unknown): kmh is number {
  return typeof kmh === 'number' && Number.isFinite(kmh) && kmh >= WATCH_PACE_MIN_KMH && kmh <= WATCH_PACE_MAX_KMH;
}

export interface WatchExportInput {
  trail: WatchExportTrail;
  range: WatchExportRange;
  budget: WatchBudget;
  format: WatchFormat;
  /** Waypoint types left out: the screen's checklist. A place the plan names is kept whatever its type. */
  excludeTypes: readonly string[];
  /** Fold names to ASCII (Ōtaki → Otaki). A name with no Latin letters is never folded to nothing. */
  asciiNames: boolean;
  /** The plan's night and resupply stops in range (`planStopsForExport`), in active route km. */
  planStops?: readonly PlanStopInput[];
  /** Required for FIT; ignored for GPX, which carries no times. */
  pace?: WatchPace;
  /** When the FIT course starts, Unix seconds: the caller's clock, so output is reproducible. Required for FIT. */
  startTime?: number;
  /** The trail's page, for the GPX `<metadata><link>`. */
  link?: string;
  /** km → text for GPX waypoint descriptions; metric when absent. */
  formatDistance?: (km: number) => string;
  /** Also list source steps longer than this (m) in each file's stats. No default: how far is too far is the hiker's call. */
  flagSegmentsOverM?: number;
  /** Write `<sym>` in the GPX. Default true (see `watch-gpx`). */
  gpxSym?: boolean;
  /** FIT: use only the course point types old firmware knows (`WAYPOINT_SYMBOLS`' `fitLegacy`). Default false. */
  fitLegacyTypes?: boolean;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

/** The facts about one file, for the export screen. Nothing here is a judgement. */
export interface WatchFileStats {
  /** Which stretch of a range cut by a route break this file is; absent when the range is one stretch. */
  part?: { index: number; count: number };
  /** Active route km of the file's first and last point. */
  fromKm: number;
  toKm: number;
  /** Length along the trail's own km ladder, not the sum of the thinned points. */
  distanceKm: number;
  /** Climb and descent from the trail's own figures for the stretch; null when the trail has no elevation. */
  ascentM: number | null;
  descentM: number | null;
  /** Points of the source track in the stretch, and points written. */
  sourcePoints: number;
  trackPoints: number;
  /** The farthest any dropped point lies from the written line, m (0 when none was dropped). */
  maxErrorM: number;
  /** The longest step between two source points, m: how coarse the trail data itself is here. */
  longestSourceSegmentM: number;
  /** Source steps over `flagSegmentsOverM`, when that was given. */
  longSegments: LongSegment[];
  /** On-route waypoints in the stretch, before the type filter. */
  waypointsInRange: number;
  /** The same waypoints counted by type (lower-cased): what an export screen's type checklist lists. */
  waypointsInRangeByType: Record<string, number>;
  /** Course points written (waypoints kept, plus plan stops that are no waypoint). */
  waypointsWritten: number;
  /** Left out by the type checklist, and by the cap, per waypoint type. */
  excludedByType: Record<string, number>;
  cappedByType: Record<string, number>;
  /** Course points that could not sit on their own track point because the track budget was too small. */
  waypointsMoved: number;
  /**
   * Course points on the file's first track point, which COROS's app is known not to show as
   * checkpoints. 0 unless the stretch or the track budget is too short to move them in from the start.
   */
  waypointsOnFirstPoint: number;
  /**
   * Course points written at a position an earlier one of the file holds, of which COROS's app keeps
   * one. 0 unless the stretch or the track budget is too short to give each a point of its own.
   */
  waypointsSharingAPosition: number;
  /** FIT only: the walking time the file states, from the pace given. */
  estimatedHours?: number;
}

export interface WatchExportFile {
  /** Slugged from the course name, with `-watch` and the format's extension. */
  fileName: string;
  mimeType: string;
  /** GPX text, or FIT bytes. */
  contents: string | Uint8Array;
  /** The name the watch lists, cut to `budget.courseNameChars`. */
  courseName: string;
  stats: WatchFileStats;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

function sum(counts: Record<string, number>): number {
  return Object.values(counts).reduce((total, n) => total + n, 0);
}

function budgetFigure(budget: WatchBudget, key: keyof WatchBudget, what: string): number {
  const value = budget[key];
  const min = WATCH_BUDGET_MIN[key];
  const max = WATCH_BUDGET_MAX[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.floor(value) < min || Math.floor(value) > max) {
    throw new RangeError(`Watch export: ${what} must be a number from ${min} to ${max}, got ${String(value)}`);
  }
  return Math.floor(value);
}

/**
 * The km of each point of a stretch as a FIT's records carry them.
 *
 * A trail's own km, wherever every step with a length has one. The phone's
 * reduced tracks round km to 0.1, so runs of points read the same km: written
 * as they are, a course's distance stood still for several records and then
 * jumped 100 m, each run sharing one timestamp at speed 0. For such a track
 * the km are worked out from the positions instead (`haversineDistance`),
 * scaled so the stretch still runs from its own first km to its last: the
 * course is as long as the route says, and every record moves on.
 */
function fitKmLadder(points: readonly WatchTrackPoint[]): number[] {
  const own = points.map(point => point.dist);
  const steps: number[] = [0];
  let coarse = false;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const metres = haversineDistance(a.lat, a.lon, b.lat, b.lon);
    steps.push(metres);
    // Five metres: more than the last-digit rounding of a full track's km can hide.
    if (b.dist <= a.dist && metres >= 5) coarse = true;
  }
  if (!coarse) return own;
  const walked = steps.reduce((total, metres) => total + metres, 0);
  const span = own[own.length - 1] - own[0];
  if (!(walked > 0) || !(span > 0)) return own;
  const ladder: number[] = [];
  let along = 0;
  for (let i = 0; i < points.length; i++) {
    along += steps[i];
    ladder.push(own[0] + (along / walked) * span);
  }
  // Exactly the route's last km, whatever the rounding of the sum.
  ladder[ladder.length - 1] = own[own.length - 1];
  return ladder;
}

/** The trail's climb over a stretch (`calculateElevationBetween`), or null when its points carry no elevation. */
function climbOf(
  elevated: ElevationPoint[] | null,
  breakStarts: ReadonlySet<number>,
  stretch: WatchRouteStretch
): { gain: number; loss: number } | null {
  if (!elevated) return null;
  return calculateElevationBetween(stretch.fromKm, stretch.toKm, elevated, breakStarts);
}

/** Seconds from the stretch's start at each of its points, non-decreasing. */
function timingFor(
  pace: WatchPace,
  stretch: WatchRouteStretch,
  ladder: readonly number[],
  elevated: ElevationPoint[] | null,
  breakStarts: ReadonlySet<number>
): { timing: FitCourseTiming; hours: number } {
  const distanceKm = stretch.toKm - stretch.fromKm;
  if (pace.model === 'flat' || !elevated) {
    return { timing: { speedKmh: pace.baseKmh }, hours: distanceKm / pace.baseKmh };
  }
  const index = buildTimeIndex(elevated, breakStarts);
  const elapsedSeconds: number[] = [];
  let previous = 0;
  for (const km of ladder) {
    // The descent allowance is per query, so a running maximum keeps the clock from stepping back.
    const seconds = hoursBetweenIndexed(index, stretch.fromKm, km, pace.baseKmh) * 3600;
    previous = Math.max(previous, seconds);
    elapsedSeconds.push(previous);
  }
  return { timing: { elapsedSeconds }, hours: previous / 3600 };
}

/**
 * The files for one press of the export button: one per continuous stretch of
 * the range, in walking order. Empty when the range holds no route.
 *
 * @throws RangeError when a budget figure is unusable, or the track budget
 *   cannot hold a stretch's two ends.
 * @throws Error for FIT without a usable `pace.baseKmh` (`usableWatchPace`) or a `startTime`.
 */
export function exportForWatch(input: WatchExportInput): WatchExportFile[] {
  const { trail, range, format } = input;
  const info = WATCH_FORMATS[format];
  const maxTrackPoints = budgetFigure(input.budget, 'maxTrackPoints', 'track points');
  const maxCoursePoints = budgetFigure(input.budget, 'maxCoursePoints', 'waypoints');
  const courseNameChars = budgetFigure(input.budget, 'courseNameChars', 'course name length');
  const pointNameChars = budgetFigure(input.budget, 'pointNameChars', 'waypoint name length');

  const pace = input.pace;
  if (info.needsPace) {
    if (!pace || !usableWatchPace(pace.baseKmh)) {
      throw new Error(
        `Watch export: a FIT course needs the hiker’s pace (pace.baseKmh, ${WATCH_PACE_MIN_KMH} to ${WATCH_PACE_MAX_KMH} km/h)`
      );
    }
    if (typeof input.startTime !== 'number' || !Number.isFinite(input.startTime)) {
      throw new Error('Watch export: a FIT course needs a startTime (Unix seconds)');
    }
  }

  // A FIT string field carries fewer bytes than a long or non-Latin name has: the limit is applied
  // where names are shortened and made distinct, so the encoder never cuts one again and the
  // course name returned is the one in the file.
  const pointBytes = format === 'fit' ? { maxBytes: FIT_COURSE_POINT_NAME_BYTES } : {};
  const courseBytes = format === 'fit' ? { maxBytes: FIT_COURSE_NAME_BYTES } : {};

  const route = buildWatchRoute(trail, {
    fromKm: range.fromKm,
    toKm: range.toKm,
    maxTrackPoints,
    maxCoursePoints,
    budgetPer: 'stretch',
    excludeTypes: input.excludeTypes,
    planStops: input.planStops,
    flagSegmentsOverM: input.flagSegmentsOverM,
    pointNameLimit: { maxLength: pointNameChars, ascii: input.asciiNames, ...pointBytes },
  });

  const points = trail.track.points;
  // The trail's own elevation, for the header climb and the 'climb' pace; null when any point lacks it.
  const elevated = points.every(p => typeof p.ele === 'number' && Number.isFinite(p.ele))
    ? (points.slice() as ElevationPoint[])
    : null;
  const breakStarts = trackBreakStarts(trail);
  const count = route.stretches.length;

  return route.stretches.map((stretch, s): WatchExportFile => {
    const part = count > 1 ? { index: s, count } : undefined;
    const nameParts: CourseNameParts = {
      trailName: trail.config.name,
      trailShortName: trail.config.shortName,
      day: range.day,
      // A part of a range cut by a break is named by its own ends: the range's names fit only
      // where the range itself starts and ends, and the landings name the rest.
      from: part ? (s === 0 ? (range.fromName ?? stretch.startName) : stretch.startName) : range.fromName,
      to: part ? (s === count - 1 ? (range.toName ?? stretch.endName) : stretch.endName) : range.toName,
      part,
    };
    const name = courseName(nameParts, { maxLength: courseNameChars, ascii: input.asciiNames, ...courseBytes });
    const coursePoints = route.coursePoints.filter(cp => cp.stretch === s);
    const climb = climbOf(elevated, breakStarts, stretch);

    let contents: string | Uint8Array;
    let estimatedHours: number | undefined;
    if (format === 'fit') {
      const ladder = fitKmLadder(stretch.points);
      const { timing, hours } = timingFor(pace as WatchPace, stretch, ladder, elevated, breakStarts);
      estimatedHours = hours;
      contents = encodeFitCourse({
        name,
        points: stretch.points.map((point, i) => ({ ...point, dist: ladder[i] })),
        coursePoints: coursePoints.map(cp => ({
          lat: cp.lat,
          lon: cp.lon,
          dist: ladder[cp.index],
          name: cp.shortName,
          type: input.fitLegacyTypes ? cp.symbols.fitLegacy : cp.symbols.fit,
        })),
        startTime: input.startTime as number,
        timing,
        totalAscent: climb?.gain,
        totalDescent: climb?.loss,
      });
    } else {
      contents = watchGpx({
        name,
        points: stretch.points,
        coursePoints,
        link: input.link,
        formatDistance: input.formatDistance,
        sym: input.gpxSym,
      });
    }

    const counts = stretch.waypoints ?? { inRangeByType: {}, excludedByType: {}, cappedByType: {} };
    return {
      // The file name is not held to the watch's name length: it only has to tell files apart.
      fileName: planExportFileName(courseName(nameParts, { maxLength: 60, ascii: true }), info.extension, 'watch'),
      mimeType: info.mimeType,
      contents,
      courseName: name,
      stats: {
        ...(part ? { part } : {}),
        fromKm: stretch.fromKm,
        toKm: stretch.toKm,
        distanceKm: stretch.toKm - stretch.fromKm,
        ascentM: climb ? climb.gain : null,
        descentM: climb ? climb.loss : null,
        sourcePoints: stretch.inputPoints,
        trackPoints: stretch.points.length,
        maxErrorM: stretch.maxErrorM,
        longestSourceSegmentM: stretch.longestSourceSegmentM,
        longSegments: route.stats.longSegments.filter(segment => segment.stretch === s),
        waypointsInRange: sum(counts.inRangeByType),
        waypointsInRangeByType: counts.inRangeByType,
        waypointsWritten: coursePoints.length,
        excludedByType: counts.excludedByType,
        cappedByType: counts.cappedByType,
        waypointsMoved: coursePoints.filter(cp => cp.snapM > 0).length,
        waypointsOnFirstPoint: coursePoints.filter(cp => cp.index === 0).length,
        waypointsSharingAPosition: coursePointsSharing(coursePoints),
        ...(estimatedHours !== undefined ? { estimatedHours } : {}),
      },
    };
  });
}

// ---------------------------------------------------------------------------
// The stats line (shared wording, so the web and the phone cannot drift)
// ---------------------------------------------------------------------------

function grouped(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

const defaultMetres = (m: number): string => `${grouped(m)} m`;

/** "Mile marker × 15, Junction × 3": counts by type, most first, with the taxonomy's labels. */
function typeCountsText(counts: Record<string, number>): string {
  return Object.entries(counts)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([type, n]) => `${waypointTypeLabel(type)} × ${n}`)
    .join(', ');
}

export interface WatchStatsText {
  /** "1,000 of 3,722 points, within 6 m of the Tracknotes track", or "All 412 points". */
  accuracy: string;
  /** "Longest gap between points in the trail data: 310 m". A fact with no threshold. */
  longestGap: string;
  /** "20 of 35 waypoints. Left out: Mile marker × 15 (over the waypoint limit)". */
  waypoints: string;
  /** Present when waypoints were moved off their own track point: by the track budget, or in from the route's first point. */
  moved?: string;
  /** Present when a waypoint is still on the route's first point (`WatchFileStats.waypointsOnFirstPoint`). */
  atStart?: string;
  /** Present when waypoints of the file share a position (`WatchFileStats.waypointsSharingAPosition`). */
  shared?: string;
}

/**
 * A file's stats as the lines both export screens show. `formatMetres` is the
 * caller's (unit preference); metres when absent. States facts only: whether
 * 300 m off the track or a 10 km gap is too much is the hiker's judgement.
 */
export function watchStatsText(
  stats: WatchFileStats,
  formatMetres: (m: number) => string = defaultMetres
): WatchStatsText {
  const accuracy =
    stats.trackPoints >= stats.sourcePoints
      ? `All ${grouped(stats.sourcePoints)} points of the Tracknotes track`
      : `${grouped(stats.trackPoints)} of ${grouped(stats.sourcePoints)} points, within ${formatMetres(Math.ceil(stats.maxErrorM))} of the Tracknotes track`;

  const excluded = typeCountsText(stats.excludedByType);
  const capped = typeCountsText(stats.cappedByType);
  const leftOut: string[] = [];
  if (excluded) leftOut.push(`${excluded} (types not ticked)`);
  if (capped) leftOut.push(`${capped} (over the waypoint limit)`);
  const kept = `${grouped(stats.waypointsWritten)} of ${grouped(Math.max(stats.waypointsInRange, stats.waypointsWritten))} waypoints`;

  return {
    accuracy,
    longestGap: `Longest gap between points in the trail data: ${formatMetres(stats.longestSourceSegmentM)}`,
    waypoints: leftOut.length > 0 ? `${kept}. Left out: ${leftOut.join('; ')}` : kept,
    ...(stats.waypointsMoved > 0
      ? {
          moved: `${grouped(stats.waypointsMoved)} ${stats.waypointsMoved === 1 ? 'waypoint was' : 'waypoints were'} moved a short way along the route, to a point the file keeps`,
        }
      : {}),
    ...(stats.waypointsSharingAPosition > 0
      ? {
          shared: `${grouped(stats.waypointsSharingAPosition)} ${stats.waypointsSharingAPosition === 1 ? 'waypoint shares' : 'waypoints share'} a point of the route with another, where some watch apps show only one`,
        }
      : {}),
    ...(stats.waypointsOnFirstPoint > 0
      ? {
          atStart: `${grouped(stats.waypointsOnFirstPoint)} ${stats.waypointsOnFirstPoint === 1 ? 'waypoint is' : 'waypoints are'} on the first point of the route, where some watch apps do not show one`,
        }
      : {}),
  };
}

/** Said once on the export screen: the watch is not the record of where water is. */
export const WATCH_WAYPOINTS_NOTE =
  'A watch may drop or rename waypoints, so check water and resupply in Tracknotes, not on the watch.';

/** Said beside a FIT export's pace: where the watch's times come from. */
export const WATCH_PACE_NOTE = 'The watch’s ETA and Virtual Partner come from this pace.';

/** Said where the range is a plan day that ends off the route. */
export const WATCH_OFF_ROUTE_NOTE =
  'The course ends at the turn-off: a walk off the route to a stop is in the day’s distance but not in the watch’s.';
