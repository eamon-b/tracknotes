/**
 * Off-track sections: stretches of a trail where the route is not a formed or
 * marked track — a glacier crossing, a gorge walked by rock-hopping, a beach,
 * travel down a riverbed — so the apps can say so where the hiker meets them.
 *
 * Three halves, all platform-neutral (no DOM, no Leaflet, RN-safe):
 *
 * - **Authoring** (`parseOffTrackFile`, `resolveOffTrackSections`): a trail's
 *   `data/trails/<dir>/off-track.json` names each section by its two ends, an
 *   end being a waypoint id (plus an optional offset), a coordinate, or a km.
 *   `buildTrail` resolves them to km on the route it has just built, so a
 *   section anchored on waypoints or coordinates survives a GPX edit that
 *   moves every km.
 * - **The built field** (`OffTrackSection`, `ProcessedTrail.offTrackSections`):
 *   `startKm`/`endKm` are main-route km on the trail as built (NOBO-absolute,
 *   the scale of `waypoints[].totalDistance` and of a GPS fix snapped to
 *   `track.points`), plus `kind` and an optional `note` and `source`.
 *   Main route only: an alternate's own sections are not modelled yet.
 *   Absent on a trail that has none, so a trail without the file builds
 *   byte-identical JSON.
 * - **Reading it** (`readOffTrackSections`, `offTrackBetween`,
 *   `offTrackAhead`, `offTrackSectionPaths`, `mirrorOffTrackSections`): what
 *   the map, the profile, the planner and the phone's distance strip use. They
 *   describe; none of them decides anything for the hiker.
 *
 * `readOffTrackSections` reads the field loosely (an unknown `kind` survives as
 * itself and is labelled generically), because the field reaches old app builds
 * over the air and a newer kind must not make an older build drop the section.
 */

import { haversineDistance } from './distance';

/** What kind of ground a section crosses. */
export const OFF_TRACK_KINDS = [
  'unmarked',
  'cross-country',
  'river',
  'snow',
  'glacier',
  'scree',
  'beach',
  'rock-hop',
] as const;

export type OffTrackKind = (typeof OFF_TRACK_KINDS)[number];

export function isOffTrackKind(value: unknown): value is OffTrackKind {
  return typeof value === 'string' && (OFF_TRACK_KINDS as readonly string[]).includes(value);
}

/** How each kind is named to the hiker. */
export const OFF_TRACK_KIND_LABELS: Record<OffTrackKind, string> = {
  unmarked: 'Unmarked route',
  'cross-country': 'Cross-country',
  river: 'River travel',
  snow: 'Snow travel',
  glacier: 'Glacier',
  scree: 'Scree and boulders',
  beach: 'Beach',
  'rock-hop': 'Rock-hopping',
};

/** The label for a kind; a kind this build does not know reads "Off-track". */
export function offTrackKindLabel(kind: string): string {
  return isOffTrackKind(kind) ? OFF_TRACK_KIND_LABELS[kind] : 'Off-track';
}

/** One built section, as `ProcessedTrail.offTrackSections` carries it. */
export interface OffTrackSection {
  /** Main-route km where it starts (NOBO-absolute on the trail as built). */
  startKm: number;
  /** Main-route km where it ends; always greater than `startKm`. */
  endKm: number;
  /** An {@link OffTrackKind}; typed loosely so newer data reads on older builds. */
  kind: OffTrackKind | (string & {});
  /** What the ground is like, in the data's words. */
  note?: string;
  /** Where the tag comes from (a description, a guidebook, a waypoint note). */
  source?: string;
}

// ---------------------------------------------------------------------------
// Authoring
// ---------------------------------------------------------------------------

/**
 * One end of an authored section:
 *
 * - `{ waypoint, offsetKm? }` — a main-route waypoint's id (a later pass's
 *   `<id>_2` picks that pass), plus km along the route from it (negative is
 *   before it). Survives any GPX edit that keeps the waypoint.
 * - `{ lat, lon }` — snapped to the nearest point of the main route (an end
 *   anchor only ever after its start), within {@link MAX_ANCHOR_SNAP_M}.
 * - `{ km }` — main-route km as built. Simplest, and the first thing a track
 *   edit moves: prefer the other two.
 */
export type OffTrackAnchor = { waypoint: string; offsetKm?: number } | { lat: number; lon: number } | { km: number };

/** One section as `off-track.json` writes it. */
export interface OffTrackSectionSpec {
  from: OffTrackAnchor;
  to: OffTrackAnchor;
  kind: OffTrackKind;
  note?: string;
  source?: string;
}

/** A coordinate anchor further than this from the main route fails the build. */
export const MAX_ANCHOR_SNAP_M = 250;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseAnchor(raw: unknown, where: string): OffTrackAnchor {
  if (!raw || typeof raw !== 'object') throw new Error(`${where}: expected an object`);
  const anchor = raw as Record<string, unknown>;
  const keys = Object.keys(anchor).sort().join(',');
  if ('waypoint' in anchor) {
    if (typeof anchor.waypoint !== 'string' || anchor.waypoint.length === 0) {
      throw new Error(`${where}: "waypoint" must be a waypoint id`);
    }
    if (keys !== 'waypoint' && keys !== 'offsetKm,waypoint') {
      throw new Error(`${where}: a waypoint anchor takes only "waypoint" and "offsetKm"`);
    }
    if ('offsetKm' in anchor && !isFiniteNumber(anchor.offsetKm)) {
      throw new Error(`${where}: "offsetKm" must be a number`);
    }
    return 'offsetKm' in anchor
      ? { waypoint: anchor.waypoint, offsetKm: anchor.offsetKm as number }
      : { waypoint: anchor.waypoint };
  }
  if ('lat' in anchor || 'lon' in anchor) {
    if (keys !== 'lat,lon' || !isFiniteNumber(anchor.lat) || !isFiniteNumber(anchor.lon)) {
      throw new Error(`${where}: a coordinate anchor is exactly { "lat": number, "lon": number }`);
    }
    if (Math.abs(anchor.lat) > 90 || Math.abs(anchor.lon) > 180) {
      throw new Error(`${where}: coordinate out of range`);
    }
    return { lat: anchor.lat, lon: anchor.lon };
  }
  if ('km' in anchor) {
    if (keys !== 'km' || !isFiniteNumber(anchor.km))
      throw new Error(`${where}: a km anchor is exactly { "km": number }`);
    return { km: anchor.km };
  }
  throw new Error(`${where}: an anchor needs "waypoint", "lat"/"lon" or "km"`);
}

function optionalText(value: unknown, where: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`${where}: must be non-empty text`);
  return value;
}

/**
 * Validate an `off-track.json` document and return its sections, in file order.
 * Throws, naming the entry, on anything the build could only guess at: an
 * unknown kind, a malformed anchor, a stray key.
 */
export function parseOffTrackFile(raw: unknown, label = 'off-track.json'): OffTrackSectionSpec[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label}: expected an object`);
  const doc = raw as Record<string, unknown>;
  for (const key of Object.keys(doc)) {
    if (key !== 'sections' && key !== 'note') throw new Error(`${label}: unknown key "${key}"`);
  }
  if (!Array.isArray(doc.sections)) throw new Error(`${label}: "sections" must be an array`);
  return doc.sections.map((entry, i) => {
    const where = `${label} sections[${i}]`;
    if (!entry || typeof entry !== 'object') throw new Error(`${where}: expected an object`);
    const section = entry as Record<string, unknown>;
    for (const key of Object.keys(section)) {
      if (!['from', 'to', 'kind', 'note', 'source'].includes(key)) {
        throw new Error(`${where}: unknown key "${key}"`);
      }
    }
    if (!isOffTrackKind(section.kind)) {
      throw new Error(`${where}: "kind" must be one of ${OFF_TRACK_KINDS.join(', ')}`);
    }
    const note = optionalText(section.note, `${where} note`);
    const source = optionalText(section.source, `${where} source`);
    return {
      from: parseAnchor(section.from, `${where} from`),
      to: parseAnchor(section.to, `${where} to`),
      kind: section.kind,
      ...(note !== undefined ? { note } : {}),
      ...(source !== undefined ? { source } : {}),
    };
  });
}

/** What resolving needs of the built main route. */
export interface OffTrackRoute {
  points: ReadonlyArray<{ lat: number; lon: number; dist: number }>;
  totalDistance: number;
  waypoints: ReadonlyArray<{ id?: string; totalDistance: number }>;
}

/** km rounded to the metre, so the JSON stays short and stable. */
function roundKm(km: number): number {
  return Math.round(km * 1000) / 1000;
}

/**
 * The km of the main-route point nearest (lat, lon) at or after `fromKm`,
 * projected onto the segment it lies on. Vertex-and-segment scan of the full
 * points: run once per anchor at build time.
 */
function snapKm(
  lat: number,
  lon: number,
  points: OffTrackRoute['points'],
  fromKm: number
): { km: number; metres: number } | null {
  let best: { km: number; metres: number } | null = null;
  // Local equirectangular projection around the anchor: exact enough for the
  // ~100 m segments a built track has, and only used to pick the projection.
  const cosLat = Math.cos((lat * Math.PI) / 180);
  for (let i = 0; i < points.length; i++) {
    const b = points[i];
    if (b.dist < fromKm) continue;
    const a = i > 0 && points[i - 1].dist >= fromKm ? points[i - 1] : null;
    let candidate = { lat: b.lat, lon: b.lon, km: b.dist };
    if (a) {
      const ax = (a.lon - lon) * cosLat;
      const ay = a.lat - lat;
      const bx = (b.lon - lon) * cosLat;
      const by = b.lat - lat;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
      candidate = {
        lat: a.lat + (b.lat - a.lat) * t,
        lon: a.lon + (b.lon - a.lon) * t,
        km: a.dist + (b.dist - a.dist) * t,
      };
    }
    const metres = haversineDistance(lat, lon, candidate.lat, candidate.lon);
    if (!best || metres < best.metres) best = { km: candidate.km, metres };
  }
  return best;
}

function describeAnchor(anchor: OffTrackAnchor): string {
  if ('waypoint' in anchor) {
    return anchor.offsetKm
      ? `waypoint ${anchor.waypoint} ${anchor.offsetKm > 0 ? '+' : ''}${anchor.offsetKm} km`
      : `waypoint ${anchor.waypoint}`;
  }
  if ('lat' in anchor) return `${anchor.lat}, ${anchor.lon}`;
  return `km ${anchor.km}`;
}

function resolveAnchor(anchor: OffTrackAnchor, route: OffTrackRoute, fromKm: number, where: string): number {
  let km: number;
  if ('waypoint' in anchor) {
    const waypoint = route.waypoints.find(wp => wp.id === anchor.waypoint);
    if (!waypoint) {
      throw new Error(
        `${where}: no main-route waypoint has id ${anchor.waypoint} (renamed, moved off the route or retired?)`
      );
    }
    km = waypoint.totalDistance + (anchor.offsetKm ?? 0);
  } else if ('lat' in anchor) {
    const snapped = snapKm(anchor.lat, anchor.lon, route.points, fromKm);
    if (!snapped || snapped.metres > MAX_ANCHOR_SNAP_M) {
      const far = snapped ? `${Math.round(snapped.metres)} m` : 'nowhere';
      throw new Error(
        `${where}: ${describeAnchor(anchor)} is ${far} from the main route (limit ${MAX_ANCHOR_SNAP_M} m)`
      );
    }
    km = snapped.km;
  } else {
    km = anchor.km;
  }
  if (km < -1e-9 || km > route.totalDistance + 1e-9) {
    throw new Error(
      `${where}: ${describeAnchor(anchor)} resolves to km ${km.toFixed(2)}, outside the route (0-${route.totalDistance.toFixed(2)})`
    );
  }
  return Math.min(Math.max(km, 0), route.totalDistance);
}

/**
 * Resolve authored sections to km on the route just built, sorted by start.
 * Throws, naming the entry, when an end cannot be placed or a section runs
 * backwards — a stale anchor must fail the build, not ship a wrong section.
 * Overlapping sections are allowed (a snowfield on a cross-country stretch):
 * each says what it says.
 */
export function resolveOffTrackSections(
  specs: readonly OffTrackSectionSpec[],
  route: OffTrackRoute,
  label = 'off-track.json'
): OffTrackSection[] {
  const resolved = specs.map((spec, i) => {
    const where = `${label} sections[${i}]`;
    const startKm = resolveAnchor(spec.from, route, 0, `${where} from`);
    const endKm = resolveAnchor(spec.to, route, startKm, `${where} to`);
    if (!(endKm > startKm)) {
      throw new Error(
        `${where}: ends at km ${endKm.toFixed(2)}, not after its start at km ${startKm.toFixed(2)} ` +
          '(anchors are in the direction the trail is built)'
      );
    }
    const section: OffTrackSection = { startKm: roundKm(startKm), endKm: roundKm(endKm), kind: spec.kind };
    if (spec.note !== undefined) section.note = spec.note;
    if (spec.source !== undefined) section.source = spec.source;
    return section;
  });
  return resolved.sort((a, b) => a.startKm - b.startKm || a.endKm - b.endKm);
}

// ---------------------------------------------------------------------------
// Reading the built field
// ---------------------------------------------------------------------------

/**
 * A trail's sections as anything outside the build should read them: well-formed
 * entries only (finite km, end after start, a kind string), sorted by start.
 * Never throws — the field arrives over the air, from imports and from older or
 * newer builds than this one. An unknown kind is kept.
 */
export function readOffTrackSections(raw: unknown): OffTrackSection[] {
  if (!Array.isArray(raw)) return [];
  const sections: OffTrackSection[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const s = entry as Record<string, unknown>;
    if (!isFiniteNumber(s.startKm) || !isFiniteNumber(s.endKm) || !(s.endKm > s.startKm)) continue;
    if (typeof s.kind !== 'string' || s.kind.length === 0) continue;
    const section: OffTrackSection = { startKm: s.startKm, endKm: s.endKm, kind: s.kind };
    if (typeof s.note === 'string' && s.note.length > 0) section.note = s.note;
    if (typeof s.source === 'string' && s.source.length > 0) section.source = s.source;
    sections.push(section);
  }
  return sections.sort((a, b) => a.startKm - b.startKm || a.endKm - b.endKm);
}

/**
 * Mirror sections about the end of the trail, for the reversed direction: a
 * section from km a to b walked the other way runs from total − b to total − a.
 */
export function mirrorOffTrackSections<S extends Pick<OffTrackSection, 'startKm' | 'endKm'>>(
  sections: readonly S[],
  totalDistance: number
): S[] {
  return [...sections].reverse().map(s => ({
    ...s,
    startKm: totalDistance - s.endKm,
    endKm: totalDistance - s.startKm,
  }));
}

/** One kind's share of a stretch. */
export interface OffTrackShare {
  kind: string;
  km: number;
}

/** How much of a stretch is off-track, and of which kinds. */
export interface OffTrackSummary {
  /** km of the stretch inside any section, overlaps counted once. */
  totalKm: number;
  /** Per kind, in the order the stretch meets them; overlaps count for each kind. */
  byKind: OffTrackShare[];
}

/**
 * The off-track part of the stretch between two km (either order), on the same
 * km scale as `sections`.
 */
export function offTrackBetween(sections: readonly OffTrackSection[], fromKm: number, toKm: number): OffTrackSummary {
  const lo = Math.min(fromKm, toKm);
  const hi = Math.max(fromKm, toKm);
  const pieces: Array<[number, number]> = [];
  const byKind: OffTrackShare[] = [];
  for (const s of sections) {
    const a = Math.max(lo, s.startKm);
    const b = Math.min(hi, s.endKm);
    if (!(b > a)) continue;
    pieces.push([a, b]);
    const share = byKind.find(k => k.kind === s.kind);
    if (share) share.km += b - a;
    else byKind.push({ kind: s.kind, km: b - a });
  }
  pieces.sort((x, y) => x[0] - y[0]);
  let totalKm = 0;
  let coveredTo = -Infinity;
  for (const [a, b] of pieces) {
    const start = Math.max(a, coveredTo);
    if (b > start) totalKm += b - start;
    coveredTo = Math.max(coveredTo, b);
  }
  return { totalKm, byKind };
}

/**
 * "3.2 km off-track: glacier, rock-hopping", or null when the stretch has none.
 * `formatKm` formats a distance in the hiker's units.
 */
export function offTrackSummaryText(summary: OffTrackSummary, formatKm: (km: number) => string): string | null {
  if (summary.totalKm <= 0) return null;
  const kinds = summary.byKind.map(k => offTrackKindLabel(k.kind).toLowerCase());
  return `${formatKm(summary.totalKm)} off-track: ${kinds.join(', ')}`;
}

/** Where the hiker stands relative to the off-track sections. */
export type OffTrackPosition =
  | { state: 'inside'; section: OffTrackSection; remainingKm: number }
  | { state: 'ahead'; section: OffTrackSection; distanceKm: number };

/**
 * The section the hiker is in (the one ending last, when several overlap), or
 * else the next one ahead of `km` in the direction of travel (sections and km
 * in the same, active-direction space). Null when none is ahead. No look-ahead
 * cut-off: like "Next water", it is the next one, however far.
 */
export function offTrackAhead(sections: readonly OffTrackSection[], km: number): OffTrackPosition | null {
  let inside: OffTrackSection | null = null;
  let next: OffTrackSection | null = null;
  for (const s of sections) {
    if (km >= s.startKm && km < s.endKm) {
      if (!inside || s.endKm > inside.endKm) inside = s;
    } else if (s.startKm > km && (!next || s.startKm < next.startKm)) {
      next = s;
    }
  }
  if (inside) return { state: 'inside', section: inside, remainingKm: inside.endKm - km };
  if (next) return { state: 'ahead', section: next, distanceKm: next.startKm - km };
  return null;
}

/** A point with its km, as `track.points` and `displayPoints` carry them. */
export interface OffTrackLinePoint {
  lat: number;
  lon: number;
  dist: number;
}

/**
 * A section's line on the map: the part of `points` between its km, with a
 * point interpolated at each end, cut wherever a route break falls inside it
 * (`breakStarts`: `routeBreakStarts(breaks, which)` for the array passed). Each
 * run has at least two points.
 */
export function offTrackSectionPaths(
  points: readonly OffTrackLinePoint[],
  section: Pick<OffTrackSection, 'startKm' | 'endKm'>,
  breakStarts: ReadonlySet<number> = new Set()
): Array<Array<{ lat: number; lon: number }>> {
  const runs: Array<Array<{ lat: number; lon: number }>> = [];
  let run: Array<{ lat: number; lon: number }> = [];
  const close = () => {
    if (run.length >= 2) runs.push(run);
    run = [];
  };
  const at = (a: OffTrackLinePoint, b: OffTrackLinePoint, km: number) => {
    const span = b.dist - a.dist;
    const t = span > 0 ? (km - a.dist) / span : 0;
    return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
  };
  const push = (p: { lat: number; lon: number }) => {
    const last = run[run.length - 1];
    if (!last || last.lat !== p.lat || last.lon !== p.lon) run.push(p);
  };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (breakStarts.has(i)) {
      close();
      continue;
    }
    const lo = Math.max(a.dist, section.startKm);
    const hi = Math.min(b.dist, section.endKm);
    if (hi < lo || (hi === lo && b.dist > a.dist)) {
      close();
      continue;
    }
    push(lo === a.dist ? { lat: a.lat, lon: a.lon } : at(a, b, lo));
    push(hi === b.dist ? { lat: b.lat, lon: b.lon } : at(a, b, hi));
  }
  close();
  return runs;
}
