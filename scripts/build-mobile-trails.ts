/**
 * Build mobile-optimized trail JSON files.
 *
 * Reads the generated trail JSON from public/data/generated/,
 * reduces track.points via Douglas-Peucker to ~5000 points,
 * truncates coordinate precision, slims OSM points of interest to the fields
 * the app reads (`slimPoi`), and writes to mobile/assets/trails/.
 *
 * The noise and duplicate-flagging passes have already run in build-trails.ts;
 * this script only shrinks what they produced.
 *
 * index.json records each file's md5 and size, and `updatedAt`/`dataVersion`
 * move only for a trail whose bytes changed — they are what the app compares
 * against the R2 catalog `publish-trail-data.ts` uploads.
 *
 * It also writes each trail's full-resolution track file (`@lib/track-file`)
 * to data/track-files/<id>.track.json, from the same generated JSON. Those are
 * gitignored and not bundled: `publish-trail-data.ts` uploads them, and
 * index.json records each one's md5 and size (`trackMd5`, `trackBytes`), which
 * is what ties a track to the copy of the trail it was built with.
 *
 * Usage: tsx scripts/build-mobile-trails.ts
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { gzipSync } from 'zlib';
import { slimPoi } from '../src/lib/poi-display.js';
import { simplifyToTarget, truncatePoints } from '../src/lib/track-simplify.js';
import { buildTrackFile } from '../src/lib/track-file.js';
import { routeBreakStarts, splitAtRouteBreaks } from '../src/lib/route-breaks.js';
import { annotateCumulativeElevation, findNearestByDistance } from '../src/lib/track-geometry.js';
import type { RouteBreak, TrackPoint, TrailPOI } from '../src/lib/trail-types.js';
import {
  digestTrailFile,
  mergeIndexEntry,
  previousIndexById,
  serializeIndex,
  type MobileIndexEntry,
  type TrailIndexBase,
} from './lib/trail-data-catalog.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const GENERATED_DIR = path.join(__dirname, '..', 'public', 'data', 'generated');
const MOBILE_TRAILS_DIR = path.join(__dirname, '..', 'mobile', 'assets', 'trails');
/** Gitignored: the track files are published, never committed or bundled. */
export const TRACK_FILES_DIR = path.join(__dirname, '..', 'data', 'track-files');

/** A trail's track file name in `TRACK_FILES_DIR`. */
export function trackFileName(id: string): string {
  return `${id}.track.json`;
}

// Target ~5000 points for main track (enough for elevation profile + ~200m resolution on 1000km trail)
const TARGET_POINTS = 5000;

// The same budget again for the map line. The web's `displayPoints` is no
// longer a fixed ~3,000 whatever the trail's length — since the tolerance
// ceiling went into `calculateAdaptiveTolerance`, a long trail keeps as many as
// it needs (the CDT ~21,000) so its line stops reading as straight chords. The
// phone should not pay for that in bundle size: what it draws only has to be no
// coarser than the `points` array it already ships, which is this budget.
const DISPLAY_TARGET_POINTS = TARGET_POINTS;

/**
 * Config fields that only group trails on a list (`@lib/trail-regions`). They
 * ride in `index.json`, never in the per-trail file: a list-only change (a
 * trail newly `featured`, a state code fixed) must not move that file's md5,
 * or every installed app would download every trail again over the air.
 */
const LIST_ONLY_CONFIG_KEYS = ['country', 'states', 'featured'] as const;

export function stripListOnlyConfig(config: Record<string, unknown>): Record<string, unknown> {
  if (!LIST_ONLY_CONFIG_KEYS.some(key => key in config)) return config;
  const copy = { ...config };
  for (const key of LIST_ONLY_CONFIG_KEYS) delete copy[key];
  return copy;
}

export interface TrailJson {
  config: Record<string, unknown>;
  /** Present only for trails with a data/trails/<dir>/pois.json. Shipped slimmed. */
  pois?: TrailPOI[];
  track: {
    points: TrackPoint[];
    displayPoints: TrackPoint[];
    totalDistance: number;
    totalAscent: number;
    totalDescent: number;
    breaks?: RouteBreak[];
  };
  waypoints: Array<Record<string, unknown>>;
  alternates?: Array<{ points?: TrackPoint[]; [key: string]: unknown }>;
  sideTrips?: Array<{ points?: TrackPoint[]; [key: string]: unknown }>;
  [key: string]: unknown;
}

/**
 * Truncate waypoint coordinate precision.
 */
function truncateWaypoint(wp: Record<string, unknown>): Record<string, unknown> {
  const result = { ...wp };
  if (typeof result.lat === 'number') result.lat = Math.round(result.lat * 1e6) / 1e6;
  if (typeof result.lon === 'number') result.lon = Math.round(result.lon * 1e6) / 1e6;
  if (typeof result.elevation === 'number') result.elevation = Math.round((result.elevation as number) * 10) / 10;
  if (typeof result.distance === 'number') result.distance = Math.round((result.distance as number) * 10) / 10;
  if (typeof result.totalDistance === 'number')
    result.totalDistance = Math.round((result.totalDistance as number) * 10) / 10;
  if (typeof result.ascent === 'number') result.ascent = Math.round(result.ascent as number);
  if (typeof result.descent === 'number') result.descent = Math.round(result.descent as number);
  if (typeof result.totalAscent === 'number') result.totalAscent = Math.round(result.totalAscent as number);
  if (typeof result.totalDescent === 'number') result.totalDescent = Math.round(result.totalDescent as number);
  return truncateAccessPath(result);
}

/** The walk in is only drawn, so 1e-5° (about a metre) is plenty. */
function truncateAccessPath(wp: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(wp.offTrailPath)) return wp;
  return {
    ...wp,
    offTrailPath: (wp.offTrailPath as Array<[number, number]>).map(([lat, lon]) => [
      Math.round(lat * 1e5) / 1e5,
      Math.round(lon * 1e5) / 1e5,
    ]),
  };
}

/**
 * Simplify a copy of the main track to the phone's point budget, without
 * letting Douglas-Peucker walk across a route break.
 *
 * Simplifying the whole array at once drops the points either side of a break —
 * the endpoints of two separate lines — and joins them with one that crosses the
 * water. Measured on Te Araroa, a single pass to 5,000 points loses a boundary
 * point at three of its six breaks. So each stretch is simplified on its own and
 * the breaks are re-anchored to the concatenated result, which is what
 * `buildTrail` does for `displayPoints` (see trail-ingest.ts).
 *
 * The budget is shared out by point count, so a 1,100-point stretch and a
 * 35,000-point one are thinned by roughly the same factor rather than to the
 * same size.
 *
 * `which` names the array being thinned, because the breaks are indexed
 * separately into each (`index` into `points`, `displayIndex` into
 * `displayPoints`). The returned `boundaries` are the new first-point-after-a-
 * break offsets, one per break, for the caller to write back into whichever
 * field it just re-anchored.
 */
function simplifyMainTrack(
  points: TrackPoint[],
  breaks: RouteBreak[] | undefined,
  targetPoints: number,
  which: 'points' | 'displayPoints'
): { points: TrackPoint[]; boundaries: number[] } {
  if (!breaks || breaks.length === 0) {
    return { points: simplifyToTarget(points, targetPoints), boundaries: [] };
  }

  const stretches = splitAtRouteBreaks(points, breaks, which);
  const simplified = stretches.map(stretch =>
    // At least two points, or the stretch stops being a line at all.
    simplifyToTarget(stretch, Math.max(2, Math.round((targetPoints * stretch.length) / points.length)))
  );

  const rebuilt = simplified.flat();
  let offset = 0;
  const boundaries = simplified.slice(0, -1).map(stretch => {
    offset += stretch.length;
    return offset;
  });

  return { points: rebuilt, boundaries };
}

/**
 * Copy the cumulative climb from a full-resolution track onto a subset of it.
 *
 * `displayPoints` is what Douglas-Peucker kept of `points`, so it is a
 * subsequence of it and a single forward walk lines the two up. The walk
 * matches on `dist` as well as lat/lon: where a trail doubles back over its
 * own coordinates, a display point on the way back can share its lat/lon with
 * an outbound point the display copy dropped, and a coordinate-only match
 * would stop on that earlier pass and hand the point its climb. Both arrays
 * carry the same `dist` objects (the display copy is a subset, never
 * re-measured), so the comparison is exact up to float noise. If the walk
 * ever fails to find the next point ahead (a display copy that is not a
 * subsequence — not something `buildTrail` produces, but nothing here depends
 * on that), it gives up and falls back to the nearest full-resolution point
 * by km for the rest.
 */
function copyCumulativeOntoSubset(
  source: (TrackPoint & { cumAscent: number; cumDescent: number })[],
  subset: TrackPoint[]
): TrackPoint[] {
  let cursor = 0;
  let walking = true;
  const samePoint = (a: TrackPoint, b: TrackPoint): boolean =>
    a.lat === b.lat && a.lon === b.lon && Math.abs(a.dist - b.dist) <= SAME_DIST_KM;

  return subset.map(point => {
    let matched = -1;
    if (walking) {
      let i = cursor;
      while (i < source.length && !samePoint(source[i], point)) i++;
      if (i < source.length) {
        matched = i;
        cursor = i + 1;
      } else {
        walking = false;
      }
    }
    if (matched < 0) matched = findNearestByDistance(source, point.dist);
    return {
      ...point,
      cumAscent: source[matched].cumAscent,
      cumDescent: source[matched].cumDescent,
    };
  });
}

/** `dist` tolerance for "the same track point" (km): float noise, not metres. */
const SAME_DIST_KM = 1e-9;

export function processTrail(trail: TrailJson): TrailJson {
  // Cumulative climb, measured on the full-resolution track *before* anything is
  // thinned away. Douglas-Peucker keeps the shape of the line, not its ups and
  // downs, so summing the steps of a 5,000-point copy at runtime reported only
  // 65-86% of the real ascent (issue #69). Carried on the points it keeps, the
  // climb over any span is the difference of its two ends instead — which is the
  // full-resolution number, and matches the waypoint rows and the web.
  const annotatedPoints = annotateCumulativeElevation(
    trail.track.points,
    routeBreakStarts(trail.track.breaks, 'points')
  );

  // Simplify main track points
  const simplifiedMain = simplifyMainTrack(annotatedPoints, trail.track.breaks, TARGET_POINTS, 'points');
  const simplifiedPoints = simplifiedMain.points;

  // And the map line to its own budget. Thinning it keeps a subsequence of a
  // subsequence of the full-resolution track, so the cumulative climb below
  // still lines up point for point.
  const simplifiedDisplay = simplifyMainTrack(
    trail.track.displayPoints,
    trail.track.breaks,
    DISPLAY_TARGET_POINTS,
    'displayPoints'
  );

  // Custom-route stats are measured over displayPoints, which is thinned too, so
  // it needs the same numbers — read off the full-resolution points it came from.
  const displayPoints = copyCumulativeOntoSubset(annotatedPoints, simplifiedDisplay.points);

  // Both index fields now point into arrays this script rebuilt, so each break
  // carries the offset from whichever pass re-anchored it.
  const breaks = trail.track.breaks?.map((routeBreak, i) => ({
    ...routeBreak,
    index: simplifiedMain.boundaries[i] ?? routeBreak.index,
    displayIndex: simplifiedDisplay.boundaries[i] ?? routeBreak.displayIndex,
  }));

  // Process alternates
  const alternates = (trail.alternates ?? []).map(alt => {
    if (!alt.points || alt.points.length === 0) return alt;
    return {
      ...alt,
      points: truncatePoints(simplifyToTarget(alt.points, Math.min(alt.points.length, 1000))),
      // A place walked to from the alternate (access.json `variant`) carries its walk in.
      ...(Array.isArray(alt.waypoints)
        ? { waypoints: (alt.waypoints as Array<Record<string, unknown>>).map(truncateAccessPath) }
        : {}),
    };
  });

  // Process side trips
  const sideTrips = (trail.sideTrips ?? []).map(st => {
    if (!st.points || st.points.length === 0) return st;
    return {
      ...st,
      points: truncatePoints(simplifyToTarget(st.points, Math.min(st.points.length, 1000))),
    };
  });

  const result: TrailJson = {
    ...trail,
    config: stripListOnlyConfig(trail.config),
    track: {
      points: truncatePoints(simplifiedPoints),
      // Both arrays are thinned here, so both of a break's indices are
      // re-anchored to the result (see `breaks` above).
      displayPoints: truncatePoints(displayPoints),
      totalDistance: Math.round(trail.track.totalDistance * 10) / 10,
      totalAscent: Math.round(trail.track.totalAscent),
      totalDescent: Math.round(trail.track.totalDescent),
      ...(breaks ? { breaks } : {}),
    },
    waypoints: trail.waypoints.map(truncateWaypoint),
    alternates,
    sideTrips,
    // A trail that was never enriched keeps no `pois` key at all: absent means
    // "never fetched", which the app reads differently from "found nothing".
    ...(trail.pois ? { pois: trail.pois.map(slimPoi) } : {}),
  };
  // The web build's data time is read from this script's own index: kept, it
  // would move the md5, and with it `updatedAt`, on every build.
  delete result.dataUpdatedAt;
  return result;
}

/**
 * The app's file for a trail, from the web build's JSON for it: the exact
 * bytes `main` writes (and `index.json` hashes). `build-trails.ts` uses it to
 * tell whether the committed app data is the data it has just built.
 */
export function mobileTrailFile(trail: TrailJson): { optimized: TrailJson; json: string } {
  const optimized = processTrail(trail);
  return { optimized, json: JSON.stringify(optimized) };
}

/**
 * The exact bytes of a trail's full-resolution track file, from the web
 * build's JSON for it — the same input `mobileTrailFile` thins, so the two
 * describe one build of the trail.
 */
export function trackFileJson(id: string, trail: TrailJson): string {
  return JSON.stringify(buildTrackFile(id, trail));
}

function fail(message: string): never {
  console.error(`build:mobile-trails: ${message}`);
  process.exit(1);
}

/**
 * Why the generated web data cannot be turned into the app's, or `null`.
 *
 * Writing the app's index from incomplete input drops a trail from every phone
 * without a word: a generated file missing, or a trail the app bundles absent
 * from the generated index because `build:trails` failed it (it then writes the
 * index without that trail). Both used to be a `SKIP` line and exit 0.
 */
export function missingInputProblem(
  generatedIds: string[],
  bundledIds: string[],
  hasGeneratedFile: (id: string) => boolean
): string | null {
  const noFile = generatedIds.filter(id => !hasGeneratedFile(id));
  if (noFile.length > 0) {
    return (
      `public/data/generated/index.json lists ${noFile.join(', ')} but there is no generated file for ` +
      `${noFile.length === 1 ? 'it' : 'them'}. Run \`npm run sync:te-araroa && npm run build:trails\` and fix ` +
      'any trail it reports.'
    );
  }
  const generated = new Set(generatedIds);
  const dropped = bundledIds.filter(id => !generated.has(id));
  if (dropped.length > 0) {
    return (
      `the app bundles ${dropped.join(', ')} but public/data/generated/index.json does not list ` +
      `${dropped.length === 1 ? 'it' : 'them'}, so the app index would drop ${dropped.length === 1 ? 'it' : 'them'}. ` +
      'Run `npm run sync:te-araroa && npm run build:trails` and fix any trail it reports. To retire a trail on ' +
      'purpose, delete its file and entry from mobile/assets/trails/ first.'
    );
  }
  return null;
}

export function main() {
  // Read the index
  const indexPath = path.join(GENERATED_DIR, 'index.json');
  if (!fs.existsSync(indexPath)) {
    fail(`${path.relative(process.cwd(), indexPath)} is missing. Run \`npm run build:trails\` first.`);
  }
  const index: TrailIndexBase[] = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));

  // Ensure output directory exists
  if (!fs.existsSync(MOBILE_TRAILS_DIR)) {
    fs.mkdirSync(MOBILE_TRAILS_DIR, { recursive: true });
  }
  fs.mkdirSync(TRACK_FILES_DIR, { recursive: true });

  // The previous index carries each trail's md5 and `updatedAt`. A trail whose
  // bytes come out the same keeps both, so a rebuild does not tell every phone
  // to download every trail again (see scripts/lib/trail-data-catalog.ts).
  const mobileIndexPath = path.join(MOBILE_TRAILS_DIR, 'index.json');
  const previousById = previousIndexById(
    fs.existsSync(mobileIndexPath) ? fs.readFileSync(mobileIndexPath, 'utf-8') : undefined
  );
  const problem = missingInputProblem(
    index.map(entry => entry.id),
    [...previousById.keys()],
    id => fs.existsSync(path.join(GENERATED_DIR, `${id}.json`))
  );
  if (problem) fail(problem);
  const now = new Date();
  // Each entry also carries the trail's `country`/`states` (after `lengthKm`,
  // via `mergeIndexEntry`) for the app's grouped My Guides list.
  const mobileIndex: MobileIndexEntry[] = [];
  let changedCount = 0;

  let totalOriginal = 0;
  let totalOptimized = 0;
  const trackLines: string[] = [];
  let totalTrack = 0;
  let totalTrackGzip = 0;

  for (const entry of index) {
    const inputPath = path.join(GENERATED_DIR, `${entry.id}.json`);
    const rawJson = fs.readFileSync(inputPath, 'utf-8');
    const trail: TrailJson = JSON.parse(rawJson);
    const originalSize = rawJson.length;

    const originalPointCount = trail.track.points.length;
    const { optimized, json: optimizedJson } = mobileTrailFile(trail);
    const optimizedSize = optimizedJson.length;

    const outputPath = path.join(MOBILE_TRAILS_DIR, `${entry.id}.json`);
    fs.writeFileSync(outputPath, optimizedJson);

    totalOriginal += originalSize;
    totalOptimized += optimizedSize;

    // POI payload is the one part of the asset that grew in 2026-09; print it
    // so a fetch that doubles a trail's POI count is visible in the build log.
    const poiCount = optimized.pois?.length ?? 0;
    const poiKb = poiCount > 0 ? JSON.stringify(optimized.pois).length / 1024 : 0;

    console.log(
      `  ${entry.id}: ${(originalSize / 1024 / 1024).toFixed(2)}MB -> ${(optimizedSize / 1024 / 1024).toFixed(2)}MB` +
        ` (${originalPointCount} -> ${optimized.track.points.length} pts` +
        `, POIs: ${poiCount} (${poiKb.toFixed(1)} KB))`
    );

    // The full-resolution track, from the same generated JSON.
    let trackJson: string;
    try {
      trackJson = trackFileJson(entry.id, trail);
    } catch (error) {
      fail(`cannot build the track file: ${(error as Error).message}`);
    }
    fs.writeFileSync(path.join(TRACK_FILES_DIR, trackFileName(entry.id)), trackJson);
    const trackDigest = digestTrailFile(trackJson);
    const trackGzip = gzipSync(trackJson).byteLength;
    totalTrack += trackDigest.bytes;
    totalTrackGzip += trackGzip;
    const variantPoints = [...(trail.alternates ?? []), ...(trail.sideTrips ?? [])].reduce(
      (sum, variant) => sum + (variant.points?.length ?? 0),
      0
    );
    trackLines.push(
      `  ${entry.id}: ${originalPointCount} + ${variantPoints} variant pts, ` +
        `${(trackDigest.bytes / 1024).toFixed(0)} KB (${(trackGzip / 1024).toFixed(0)} KB gzip)`
    );

    // Build mobile index entry, hashed over the exact bytes just written
    const previous = previousById.get(entry.id);
    const indexEntry = mergeIndexEntry(
      {
        id: entry.id,
        name: entry.name,
        shortName: entry.shortName,
        lengthKm: entry.lengthKm,
        country: entry.country,
        states: entry.states,
      },
      digestTrailFile(optimizedJson),
      previous,
      now,
      trackDigest
    );
    if (indexEntry.updatedAt !== previous?.updatedAt) changedCount++;
    mobileIndex.push(indexEntry);
  }

  // Write mobile index
  fs.writeFileSync(mobileIndexPath, serializeIndex(mobileIndex));

  console.log('');
  console.log(`Total: ${(totalOriginal / 1024 / 1024).toFixed(2)}MB -> ${(totalOptimized / 1024 / 1024).toFixed(2)}MB`);
  console.log(`Wrote ${mobileIndex.length} trails + index.json to ${MOBILE_TRAILS_DIR}`);
  console.log('');
  console.log('Full-resolution track files (published, not bundled):');
  for (const line of trackLines) console.log(line);
  console.log(
    `Total: ${(totalTrack / 1024 / 1024).toFixed(2)}MB (${(totalTrackGzip / 1024 / 1024).toFixed(2)}MB gzip), ` +
      `written to ${TRACK_FILES_DIR}`
  );
  console.log(
    `${changedCount} trail(s) changed content this run` +
      (changedCount > 0 ? ' — publish them with `npm run publish:trail-data`' : '')
  );
}

// Guarded so the module can be imported by a test without writing to
// mobile/assets/trails as a side effect of the import.
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main();
}
