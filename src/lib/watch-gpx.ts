/**
 * The GPX a watch app imports (spec: `plans/watch-export.md` section 3,
 * "Format"). Its own writer, not `planToGpx` or the trail GPX: those are the
 * planning and archive exports, and a watch needs a narrower file.
 *
 * - Exactly one `<trk>` with one `<trkseg>`: the only shape known to import on
 *   Garmin Connect, which reads the first track of a file and nothing else. A
 *   route break is therefore a file boundary, decided by the caller
 *   (`watch-export` writes one file per stretch).
 * - `<ele>` on every point that has one, and no `<time>`: a time is a pace
 *   claim, and a plain planned track is what every brand takes.
 * - Each `<wpt>` at the exact coordinates of a track point, written from that
 *   track point and through the same formatter, because Suunto matches a
 *   waypoint to the route only when it sits on a route point and Garmin
 *   Connect drops one further than about 35 m from the line.
 * - Suunto's word in `<type>`, a Garmin symbol name in `<sym>`
 *   (`watch-route`'s `WAYPOINT_SYMBOLS`), and one `<link>` to the trail page in
 *   `<metadata>`.
 *
 * All text goes through `xmlText`. RN-safe: no DOM, no Node; a string out.
 */

import { OFF_TRAIL_THRESHOLD_M } from './position-on-trail';
import type { PlanStopRole, WatchCoursePoint } from './watch-route';
import { xmlText } from './xml-text';

/** One point of the line. */
export interface WatchGpxPoint {
  lat: number;
  lon: number;
  /** Metres; absent or non-finite writes no `<ele>`. */
  ele?: number | null;
}

/** What the writer reads of a course point (`buildWatchRoute`'s `coursePoints`, one stretch's). */
export interface WatchGpxCoursePoint extends Pick<
  WatchCoursePoint,
  'name' | 'shortName' | 'index' | 'symbols' | 'offRouteM' | 'offTrailKm'
> {
  roles: readonly PlanStopRole[];
}

export interface WatchGpxInput {
  /** The course name, already cut to the watch's length. */
  name: string;
  /** One continuous stretch of route: never the two sides of a route break. */
  points: readonly WatchGpxPoint[];
  /** Course points of this stretch; `index` is the point of `points` each sits on. */
  coursePoints?: readonly WatchGpxCoursePoint[];
  /** The trail's page, for `<metadata><link>`. Written only when it is an http(s) URL. */
  link?: string;
  /** km → text for a `<desc>` ("1.4 km off route"); metric when absent, as in `plan-export`. */
  formatDistance?: (km: number) => string;
  /**
   * Write `<sym>` (Garmin's symbol names). Default true; the column is
   * unverified, so a device test can turn it off without touching the table.
   */
  sym?: boolean;
}

const defaultDistance = (km: number): string =>
  km < 1 ? `${Math.round((km * 1000) / 10) * 10} m` : `${km.toFixed(1)} km`;

/** A coordinate to 6 decimals (about 0.1 m), the precision the trail data is stored at. */
function coord(value: number): string {
  return value.toFixed(6);
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function eleText(ele: number | null | undefined): string | null {
  return finite(ele) ? String(Math.round(ele * 10) / 10) : null;
}

const ROLE_TEXT: Record<PlanStopRole, string> = {
  'night-stop': 'Night stop',
  resupply: 'Resupply stop',
};

/**
 * A course point's `<desc>`: the full name when the watch's name was cut, the
 * plan's role, and how far off the route the place is — the course point is
 * at the turn-off, and the walk to the place is not part of the course.
 */
function describe(cp: WatchGpxCoursePoint, fmtKm: (km: number) => string): string {
  const parts: string[] = [];
  if (cp.name && cp.name !== cp.shortName) parts.push(cp.name);
  for (const role of cp.roles) parts.push(ROLE_TEXT[role]);
  if (finite(cp.offTrailKm) && cp.offTrailKm > 0) parts.push(`${fmtKm(cp.offTrailKm)} off route`);
  else if (cp.offRouteM > OFF_TRAIL_THRESHOLD_M) parts.push(`${fmtKm(cp.offRouteM / 1000)} off route`);
  return parts.join(' · ');
}

/**
 * One stretch of route as a GPX 1.1 document for a watch.
 *
 * @throws Error when the stretch has fewer than two points, a point has no
 *   usable position, or a course point's `index` is not a point of the stretch.
 */
export function watchGpx(input: WatchGpxInput): string {
  const { points } = input;
  const fmtKm = input.formatDistance ?? defaultDistance;
  if (points.length < 2) throw new Error('Watch GPX: at least two points are needed');
  points.forEach((p, i) => {
    if (!finite(p.lat) || !finite(p.lon)) throw new Error(`Watch GPX: point ${i} has a non-finite lat or lon`);
  });

  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push('<gpx version="1.1" creator="Tracknotes" xmlns="http://www.topografix.com/GPX/1/1">');
  lines.push('  <metadata>');
  lines.push(`    <name>${xmlText(input.name)}</name>`);
  const link = input.link?.trim();
  if (link && /^https?:\/\/\S+$/i.test(link)) lines.push(`    <link href="${xmlText(link)}"/>`);
  lines.push('  </metadata>');

  for (const cp of input.coursePoints ?? []) {
    const at = Number.isInteger(cp.index) ? points[cp.index] : undefined;
    if (!at) throw new Error(`Watch GPX: course point "${cp.name}" is not on a point of the stretch`);
    lines.push(`  <wpt lat="${coord(at.lat)}" lon="${coord(at.lon)}">`);
    const ele = eleText(at.ele);
    if (ele !== null) lines.push(`    <ele>${ele}</ele>`);
    lines.push(`    <name>${xmlText(cp.shortName || cp.name)}</name>`);
    const desc = describe(cp, fmtKm);
    if (desc) lines.push(`    <desc>${xmlText(desc)}</desc>`);
    if (input.sym !== false && cp.symbols.gpxSym) lines.push(`    <sym>${xmlText(cp.symbols.gpxSym)}</sym>`);
    lines.push(`    <type>${xmlText(cp.symbols.suunto)}</type>`);
    lines.push('  </wpt>');
  }

  lines.push('  <trk>');
  lines.push(`    <name>${xmlText(input.name)}</name>`);
  lines.push('    <trkseg>');
  for (const p of points) {
    const ele = eleText(p.ele);
    lines.push(
      ele === null
        ? `      <trkpt lat="${coord(p.lat)}" lon="${coord(p.lon)}"/>`
        : `      <trkpt lat="${coord(p.lat)}" lon="${coord(p.lon)}"><ele>${ele}</ele></trkpt>`
    );
  }
  lines.push('    </trkseg>');
  lines.push('  </trk>');
  lines.push('</gpx>');
  return lines.join('\n') + '\n';
}
