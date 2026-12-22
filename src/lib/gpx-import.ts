/**
 * Runtime GPX import: an arbitrary user file in, a full {@link ProcessedTrail}
 * out, plus a report of everything the UI should warn about.
 *
 * This is the same pipeline the build script runs (`buildTrail`), with three
 * differences that only make sense for untrusted input:
 * - elevation cleaning is ON (spike removal + smoothing + a noise band on
 *   ascent and descent), because barometric tracks inflate ascent 2-3×;
 * - waypoint ids are minted locally with a `uw_` prefix, so an imported
 *   waypoint can never collide with a registry id or reach the comments API;
 * - the trail id is `u_` + a content hash, so re-importing the same file lands
 *   on the same trail instead of creating a duplicate.
 *
 * React-Native safe: no Node or browser globals at module scope, and no crypto
 * dependency (Hermes has neither `crypto.subtle` nor `crypto.getRandomValues`
 * without a native module). Callers on mobile pass the fast-xml-parser adapter
 * from `xml-adapter-fxp`; web callers can omit the adapter and get DOMParser.
 */

import { parseGpx, type GpxParseLimits } from './gpx-parser';
import { calculateElevationStats, fillMissingElevation, removeElevationSpikes, smoothElevation } from './gpx-optimizer';
import { importedWaypointType, waypointTypeFromSymbol } from './import-waypoint-types';
import { simplifyToTargetIndices, simplifyTrack } from './track-simplify';
import {
  buildTrail,
  calculateAdaptiveTolerance,
  DEFAULT_TARGET_DISPLAY_POINTS,
  DEFAULT_WAYPOINT_MAX_DISTANCE_METERS,
  flattenGpx,
  type BuildTrailDiagnostics,
  type ParsedGpxResult,
} from './trail-ingest';
import { GAP_WARNING_THRESHOLD_METERS } from './track-classification';
import { addWaypointVertices } from './waypoint-vertices';
import { haversineDistance } from './distance';
import type { SelfRetrace } from './track-spurs';
import type { CombineTracksWarning, GpxPoint, GpxTrack } from './types';
import type { ProcessedTrail, RouteVariant, TrailConfig, TrailWaypoint } from './trail-types';
import type { XmlAdapter } from './xml-adapter';

/** Point budget for the full-resolution track of an imported trail. */
export const IMPORT_TARGET_POINTS = 5000;

/** Spike threshold (m) used when cleaning imported elevation data. */
const IMPORT_SPIKE_THRESHOLD_METERS = 50;
/** Moving-average window (points) used when smoothing imported elevation. */
const IMPORT_SMOOTHING_WINDOW = 7;
/**
 * Hysteresis band (m) for an imported trail's ascent and descent: a change
 * counts once it reaches this far from the last counted elevation.
 */
const IMPORT_ASCENT_THRESHOLD_METERS = 3;

export interface ImportGpxOptions {
  /** Override the trail name (defaults to `<metadata><name>`, then track name). */
  name?: string;
  /**
   * Thin each source track to about this many points once the trail is built
   * and measured (see `thinTrail`). Pass 0
   * to keep full resolution. Defaults to {@link IMPORT_TARGET_POINTS}.
   */
  targetPoints?: number;
  /** Target size of the map-display copy (defaults to buildTrail's 3000). */
  targetDisplayPoints?: number;
  /** XML backend. Mobile must pass `fxpXmlAdapter`; web defaults to DOMParser. */
  adapter?: XmlAdapter;
  /** Force a trail id instead of deriving `u_<hash>` from the file contents. */
  id?: string;
  /** Match radius (m) between waypoints and the route (default 500). */
  waypointMaxDistance?: number;
  /** Parser size/point caps (defaults: `GPX_MAX_FILE_SIZE`, `GPX_MAX_POINT_COUNT`, `GPX_MAX_WAYPOINT_COUNT` in `gpx-parser`). */
  limits?: GpxParseLimits;
  /** Turn off spike removal / smoothing / thresholded ascent (default: on). */
  cleanElevation?: boolean;
}

/** Data-quality facts about an import, for the UI to surface. */
export interface ImportReport {
  /** Synthetic trail id (`u_` + content hash). */
  trailId: string;
  /** Resolved trail name. */
  name: string;
  /** False when the file has no usable `<ele>` data (flat profile ahead). */
  hasElevation: boolean;
  /** True when raw elevation looks like barometric noise (inflated ascent). */
  elevationLooksNoisy: boolean;
  /** Track/route points in the source file. */
  sourcePointCount: number;
  /** Points on the built main route (after any simplification). */
  pointCount: number;
  /** Waypoints matched to the route. */
  waypointCount: number;
  /** Waypoints too far from the route to be matched. */
  offTrailWaypointCount: number;
  /**
   * Waypoints whose type was guessed from words in their name ("Wallaby Creek
   * Campsite" → `campsite`) because nothing else identified them.
   */
  keywordTypedWaypointCount: number;
  /**
   * Waypoints still typed `waypoint` after every tier had a go — the ones a
   * user may want to retype by hand.
   */
  unclassifiedWaypointCount: number;
  /** `<trk>` (or fallback `<rte>`) tracks found in the file. */
  tracksFound: number;
  /** How many of them were chained together into the main route. */
  tracksCombined: number;
  alternateCount: number;
  sideTripCount: number;
  /**
   * Alternative trail ends (`Terminus: <name>` tracks). They are carried inside
   * `sideTrips` and told apart by `type`, so this counts them separately rather
   * than folding them into `sideTripCount`.
   */
  terminusCount: number;
  /** Gaps between chained tracks — the route may be discontinuous here. */
  gapWarnings: CombineTracksWarning[];
  /**
   * OpenStreetMap points of interest that came with the trail, excluding those
   * flagged as duplicating a curated waypoint (the app never shows those as
   * POIs, so counting them would overstate what arrived).
   *
   * Always 0 from {@link importGpx}: a GPX file carries no POIs, and the
   * enrichment that finds them runs afterwards, on the web. Only the
   * `.tracknotes.json` handoff branch (`handoffImportReport`) can report a
   * non-zero count.
   */
  poiCount: number;
  /** Whether the source track was simplified to the point budget. */
  simplified: boolean;
  /** Human-readable warnings, ready to render. */
  warnings: string[];
}

export interface ImportGpxResult {
  trail: ProcessedTrail;
  report: ImportReport;
}

/**
 * Parse and ingest a user-supplied GPX file.
 *
 * @throws when the XML is malformed, a coordinate is unparseable, the file
 * exceeds the size/point caps, or it contains no track/route points at all.
 */
export function importGpx(xmlText: string, options: ImportGpxOptions = {}): ImportGpxResult {
  const parsed = parseGpx(xmlText, options.adapter, options.limits);
  // Keyword inference is enabled once, on `buildTrail` below, not here as well:
  // the pass only ever types waypoints nothing else has typed, so doing it in
  // both places would leave `buildTrail` nothing to do and report zero
  // keyword-typed waypoints. `flattenGpx` offers the same flag for callers that
  // stop at flattening.
  const beside = (points: GpxPoint[]): GpxPoint[] =>
    addWaypointVertices(points, parsed.waypoints, options.waypointMaxDistance ?? DEFAULT_WAYPOINT_MAX_DISTANCE_METERS);
  const gpx = flattenGpx({
    ...parsed,
    // Within a segment only: the jump from one to the next is not trail.
    tracks: parsed.tracks.map(track => ({
      ...track,
      segments: track.segments.map(segment => ({ ...segment, points: beside(segment.points) })),
    })),
    routes: parsed.routes.map(route => ({ ...route, points: beside(route.points) })),
    waypoints: parsed.waypoints.map(wp => ({ ...wp, type: importedWaypointType(wp.type) })),
  });
  // A symbol settles what no type, prefix or known town did, before the words in the name are tried.
  gpx.waypoints.forEach((wp, i) => {
    if (wp.type === 'waypoint') wp.type = waypointTypeFromSymbol(parsed.waypoints[i].sym) ?? wp.type;
  });

  const source = flattenGpx(parsed).tracks.flatMap(track => track.points);
  const sourcePointCount = source.length;
  if (sourcePointCount === 0) {
    throw new Error('GPX file contains no track or route points');
  }

  const trailId = options.id ?? `u_${hashString(xmlText)}`;
  const name = resolveTrailName(options.name, gpx);

  const hasElevation = gpx.tracks.some(track => track.points.some(p => Number.isFinite(p.ele) && p.ele !== 0));
  const cleanElevation = options.cleanElevation ?? true;
  const elevationLooksNoisy = hasElevation && cleanElevation && looksNoisy(longestTrackPoints(gpx));

  const targetPoints = options.targetPoints ?? IMPORT_TARGET_POINTS;
  const simplified = targetPoints > 0 && gpx.tracks.some(track => track.points.length > targetPoints);

  const config: TrailConfig = {
    id: trailId,
    name,
    shortName: name,
    region: 'Imported',
    lengthKm: 0,
    gpxFile: '',
    waypointMaxDistance: options.waypointMaxDistance,
    direction: { default: 'Start → End', reversed: 'End → Start' },
    source: 'imported',
    // Recorded up front so every later consumer (plan labelling, the "fetch
    // elevation" offer) can ask the trail rather than having to keep the import
    // report around. `applyElevation` flips this to 'backfilled'.
    elevationSource: hasElevation ? 'gpx' : 'none',
  };

  const collected: BuildTrailDiagnostics[] = [];
  const warnings: string[] = [];

  const targetDisplayPoints = options.targetDisplayPoints ?? DEFAULT_TARGET_DISPLAY_POINTS;

  // Built from every point in the file, then thinned: distance, climb and
  // waypoint positions measured along an already thinned line come out short
  // (25 km of the Bibbulmun's 980, and half its climb).
  const fullTrail = buildTrail(gpx, {
    config,
    // The display copy of a track about to be thinned is made from the thinned one.
    targetDisplayPoints: simplified ? Infinity : targetDisplayPoints,
    combineUnclassifiedTracks: true,
    // A user's file has no CalTopo folders and no `C:`/`WT:` prefixes, so
    // without keyword inference every waypoint lands on 'waypoint' and the plan
    // calculators find no water and no resupply at all. The curated build
    // leaves this off — its folder/prefix data is authoritative.
    inferWaypointTypesFromKeywords: true,
    duplicateWaypointIds: 'suffix',
    mintWaypointIds: mintImportedWaypointIds,
    elevation: cleanElevation
      ? {
          removeSpikes: true,
          spikeThreshold: IMPORT_SPIKE_THRESHOLD_METERS,
          smooth: true,
          smoothingWindow: IMPORT_SMOOTHING_WINDOW,
          ascentThreshold: IMPORT_ASCENT_THRESHOLD_METERS,
        }
      : undefined,
    // buildTrail's `warn` advice is written for trail.json authors; imports
    // word their own from the structured diagnostics below.
    onDiagnostics: d => collected.push(d),
  });

  // buildTrail always calls onDiagnostics before returning.
  const built = collected[0];
  if (!built) throw new Error('buildTrail reported no diagnostics');

  const trail = simplified
    ? thinTrail(fullTrail, built.mainTrackPointCounts, targetPoints, targetDisplayPoints)
    : fullTrail;

  for (const gap of built.gapWarnings) {
    warnings.push(
      `${gap.gapMeters.toFixed(0)}m gap between "${gap.fromTrack}" and "${gap.toTrack}" — ` +
        'the route may be discontinuous here.'
    );
  }
  for (const track of parsed.tracks) {
    const gaps = segmentGaps(track);
    if (gaps.length === 0) continue;
    warnings.push(
      `"${track.name || 'Unnamed'}" stops and starts again somewhere else ` +
        `${gaps.length === 1 ? 'once' : `${gaps.length} times`} ` +
        `(${gaps.length === 1 ? '' : 'at most '}${Math.max(...gaps).toFixed(0)}m apart) — ` +
        'the gap is drawn as a straight line and counted in the length.'
    );
  }
  for (const retrace of built.selfRetraces) {
    warnings.push(describeSelfRetrace(retrace));
  }
  if (!hasElevation) {
    warnings.push('No elevation data in this file: the profile is flat and day estimates are distance-only.');
  } else {
    if (elevationLooksNoisy) {
      warnings.push('Elevation looks noisy (barometric?); spikes were smoothed before totalling ascent.');
    }
    const missing = source.filter(p => p.eleMissing).length;
    if (missing > 0 && cleanElevation) {
      warnings.push(
        `${missing.toLocaleString('en')} of ${sourcePointCount.toLocaleString('en')} points have no elevation: ` +
          'their height was filled in from the points either side.'
      );
    }
  }

  const report: ImportReport = {
    trailId,
    name,
    hasElevation,
    elevationLooksNoisy,
    sourcePointCount,
    pointCount: trail.track.points.length,
    waypointCount: built.waypointCount,
    offTrailWaypointCount: built.offTrailWaypointCount,
    keywordTypedWaypointCount: built.keywordTypedWaypointCount,
    unclassifiedWaypointCount: built.unclassifiedWaypointCount,
    tracksFound: built.tracksFound,
    tracksCombined: built.mainTracksCombined,
    alternateCount: built.alternateCount,
    sideTripCount: built.sideTripCount,
    terminusCount: built.terminusCount,
    gapWarnings: built.gapWarnings,
    // A GPX file has no POIs; only the handoff branch can report any.
    poiCount: 0,
    simplified,
    warnings,
  };

  return { trail, report };
}

/**
 * The jumps between one `<trkseg>` and the next that are too long to be a
 * recorder pausing, in metres. The segments are joined into one line, so
 * nothing downstream can tell a jump from ground that was walked.
 */
function segmentGaps(track: GpxTrack): number[] {
  const segments = track.segments.filter(segment => segment.points.length > 0);
  const gaps: number[] = [];
  for (let i = 1; i < segments.length; i++) {
    const from = segments[i - 1].points[segments[i - 1].points.length - 1];
    const to = segments[i].points[0];
    const metres = haversineDistance(from.lat, from.lon, to.lat, to.lon);
    if (metres > GAP_WARNING_THRESHOLD_METERS) gaps.push(metres);
  }
  return gaps;
}

/**
 * Bring a built trail down to the point budget, `targetPoints` per source
 * track. Every figure stays the one measured on all the points: a kept point
 * keeps its km and running climb, as in the bundled trails' phone copies. A
 * waypoint's and a junction's own point is always kept, so indices move exactly.
 * An imported trail has no route breaks, so there are none to carry.
 */
function thinTrail(
  trail: ProcessedTrail,
  mainTrackPointCounts: readonly number[],
  targetPoints: number,
  targetDisplayPoints: number
): ProcessedTrail {
  const budget = mainTrackPointCounts.reduce((sum, count) => sum + Math.min(count, targetPoints), 0);
  const variants = [...trail.alternates, ...trail.sideTrips];
  const pinned = [
    ...trail.waypoints.map(wp => wp.trackIndex),
    ...variants.flatMap(v => [v.startTrackIndex, v.endTrackIndex].filter(i => i !== undefined)),
  ];
  const kept = simplifyToTargetIndices(trail.track.points, budget, pinned);
  const moved = new Map(kept.map((from, to) => [from, to]));
  const points = kept.map(i => trail.track.points[i]);
  const displayPoints =
    points.length > targetDisplayPoints
      ? simplifyTrack(points, calculateAdaptiveTolerance(points, targetDisplayPoints, trail.track.totalDistance))
      : points;

  const thinVariant = (variant: RouteVariant): RouteVariant => {
    const own = simplifyToTargetIndices(
      variant.points,
      targetPoints,
      (variant.waypoints ?? []).map(wp => wp.variantTrackIndex)
    );
    const ownMoved = new Map(own.map((from, to) => [from, to]));
    const thinned: RouteVariant = { ...variant, points: own.map(i => variant.points[i]) };
    if (variant.startTrackIndex !== undefined) thinned.startTrackIndex = moved.get(variant.startTrackIndex);
    if (variant.endTrackIndex !== undefined) thinned.endTrackIndex = moved.get(variant.endTrackIndex);
    if (variant.waypoints) {
      thinned.waypoints = variant.waypoints.map(wp => ({
        ...wp,
        variantTrackIndex: ownMoved.get(wp.variantTrackIndex) as number,
      }));
    }
    return thinned;
  };

  return {
    ...trail,
    track: { ...trail.track, points, displayPoints },
    waypoints: trail.waypoints.map(wp => ({ ...wp, trackIndex: moved.get(wp.trackIndex) as number })),
    alternates: trail.alternates.map(thinVariant),
    sideTrips: trail.sideTrips.map(thinVariant),
  };
}

/**
 * Word a self-retrace for someone who can edit their GPX but not a trail.json.
 * Most retraces are the real route (a walk-in to town and back), so this is
 * advice, not an error: the fix, if one is wanted, is to move the out-and-back
 * into its own `<trk>` named as a side trip so classification lifts it off the
 * main route (see docs/gpx-import.md).
 */
function describeSelfRetrace(retrace: SelfRetrace): string {
  const where = retrace.terminal
    ? `at the ${retrace.startKm <= 1 ? 'start' : 'end'} of the route`
    : `around km ${retrace.turnaroundKm.toFixed(1)}`;
  return (
    `The route doubles back on itself for ${retrace.retraceLengthKm.toFixed(1)} km ${where}, ` +
    `so those kilometres count twice. If that section is a side trip rather than part of the ` +
    `walk, put it in its own <trk> named "Side trip: …" and re-import.`
  );
}

/**
 * Deterministic, namespaced waypoint ids for imported trails.
 *
 * `uw_` can never collide with the build registry's `w_` ids, which is what
 * keeps imported waypoints out of the comments API and out of
 * `data/waypoint-ids.json`.
 */
export function mintImportedWaypointIds(waypoints: TrailWaypoint[], config: TrailConfig): string[] {
  return waypoints.map((wp, i) => `uw_${hashString(`${config.id}|${i}|${wp.name}|${wp.lat}|${wp.lon}`)}`);
}

/**
 * Short, stable, lowercase-alphanumeric hash of a string.
 *
 * Two FNV-1a-style 32-bit lanes, base36-encoded — same alphabet as
 * `generateRouteId` in the mobile app. Not cryptographic: it only needs to make
 * accidental collisions between distinct files unlikely, and `Math.imul` keeps
 * it exact under Hermes' 32-bit integer semantics.
 */
export function hashString(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0xcbf29ce4;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ code, 0x85ebca6b);
  }
  const a = (h1 >>> 0).toString(36).padStart(7, '0');
  const b = (h2 >>> 0).toString(36).padStart(7, '0');
  return `${a}${b}`.slice(0, 12);
}

function resolveTrailName(explicit: string | undefined, gpx: ParsedGpxResult): string {
  const candidates = [explicit, gpx.name, gpx.tracks[0]?.name];
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed && trimmed !== 'Unnamed') return trimmed;
  }
  return 'Imported trail';
}

function longestTrackPoints(gpx: ParsedGpxResult): GpxPoint[] {
  let longest: GpxPoint[] = [];
  for (const track of gpx.tracks) {
    if (track.points.length > longest.length) longest = track.points;
  }
  return longest;
}

/**
 * Heuristic: raw sample-to-sample ascent far exceeding the cleaned, thresholded
 * ascent means the elevation channel is dominated by noise rather than terrain.
 *
 * The cleaned side goes through the same spike removal, smoothing and
 * hysteresis band as the ascent the trail reports. When the band was a
 * per-step filter it threw away most of a dense, clean track's climb, so a
 * smooth DEM export was called noisy for agreeing with itself.
 */
function looksNoisy(source: GpxPoint[]): boolean {
  const points = fillMissingElevation(source);
  if (points.length < 3) return false;
  const raw = calculateElevationStats(points, 0).gain;
  const cleaned = calculateElevationStats(
    smoothElevation(removeElevationSpikes(points, IMPORT_SPIKE_THRESHOLD_METERS), IMPORT_SMOOTHING_WINDOW),
    IMPORT_ASCENT_THRESHOLD_METERS
  ).gain;
  return raw > cleaned * 1.5 && raw - cleaned > 100;
}
