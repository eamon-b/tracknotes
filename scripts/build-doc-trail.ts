/**
 * Builds a New Zealand trail's GPX from open data: track lines from DOC's
 * open track centrelines, huts and campsites from DOC's open huts and
 * campsites layers (all CC BY 4.0, Crown Copyright: Department of Conservation
 * Te Papa Atawhai), and heights from LINZ's 8 m DEM (CC BY 4.0). Unlike the
 * Australian open-data trails, whose generator was never committed, the recipe
 * for each trail is committed beside it in `data/trails/<id>/doc-source.json`,
 * so the GPX can be regenerated when DOC's data moves; diff the waypoints
 * against the committed GPX before replacing one, as for any open-data trail.
 *
 * Usage:
 *   tsx scripts/build-doc-trail.ts <trail-id>        write data/trails/<id>/<gpxFile>
 *   tsx scripts/build-doc-trail.ts --all             every trail with a doc-source.json
 *   tsx scripts/build-doc-trail.ts --find <regex>    list DOC track segments whose name or FlocID matches
 *   tsx scripts/build-doc-trail.ts --near <lat,lon,km>  list DOC segments, huts and campsites near a point
 *   --refresh   re-download the DOC layers (cached under .cache/doc/ for 30 days)
 *   --doc-api   look the DOC places up in DOC's API (key in DOC_API_KEY, answers
 *               cached under .cache/doc-api/ for 30 days, --refresh re-fetches)
 *               and write data/trails/<id>/doc-api.json; without it the build
 *               reads that file, and fails if a DOC place is missing from it
 *
 * doc-source.json:
 * {
 *   "name": "Kepler Track",
 *   "gpxFile": "Kepler_Track.gpx",
 *   "maxGapM": 80,                      // a join between segments longer than this fails (default 80)
 *   "routes": [
 *     { "name": "Main route", "start": [lat, lon],
 *       "segments": [
 *         "KEPLERTK-TK01",                              // a DOC FlocID: the whole feature
 *         { "flocId": "X-TK02", "from": [lat, lon], "to": [lat, lon] },   // trimmed to the nearest vertices
 *         { "objectId": 4803381 },                      // one of several features sharing a FlocID
 *         { "flocId": "KEPLERTK-TK05", "parts": [2, 0] },  // only these parts of a MultiLineString (--find lists them)
 *         { "points": [[lat, lon], ...], "note": "road walk DOC does not map" },
 *         { "flocId": "X-TK03", "allowGap": 400 }       // this join may be up to 400 m
 *       ] },
 *     { "name": "Side trip: Mt Luxmore", "segments": ["KEPLERTK-TK05"] }
 *   ],
 *   "docPlaces": { "bufferM": 400, "include": ["Name"], "exclude": ["Name"], "rename": { "DOC name": "Name" } },
 *   "waypoints": [ { "name": "Control Gates", "lat": -45.44, "lon": 167.68, "type": "trailhead", "desc": "…" } ]
 * }
 * `from` and `to` are in walking order: the piece runs from the vertex
 * nearest `from` to the vertex nearest `to`, and naming either turns the
 * automatic orientation off for that piece (`reverse` likewise). `from` needs
 * `to` too; `to` alone trims a piece that starts where the route so far ends.
 * Orientation is otherwise automatic: each segment is turned to start at the end nearer
 * the route so far (the first one at the end nearer `start`, or away from the
 * second segment when there is no `start`). DOC huts and campsites within
 * `bufferM` of any route line join the waypoints (closed ones are reported and
 * left out); `include` adds ones further away by exact DOC name, `exclude`
 * drops by name. A `waypoints` entry with the same name as a DOC place replaces it.
 */

import * as fs from 'fs';
import * as path from 'path';
import { haversineDistance } from '../src/lib/distance.js';
import {
  DocApi,
  docApiKeyFromEnv,
  docPlaceKey,
  isUnmatched,
  type DocApiPlace,
  type DocApiSnapshot,
} from './lib/doc-api.js';
import {
  DOC_ATTRIBUTION,
  describeDocPlace,
  loadDocLayer,
  type DocFeature,
  type DocSnapshot,
  type LonLat,
} from './lib/doc-open-data.js';
import { LINZ_DEM_ATTRIBUTION, LinzDem, loadLinzDemIndex } from './lib/linz-dem.js';
import { detectSelfRetraces } from '../src/lib/track-spurs.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const TRAILS = path.join(ROOT, 'data/trails');
const CACHE = path.join(ROOT, '.cache');

type LatLon = [number, number];

type SegmentRef =
  | string
  | {
      flocId?: string;
      objectId?: number;
      parts?: number[];
      from?: LatLon;
      to?: LatLon;
      reverse?: boolean;
      allowGap?: number;
    }
  | { points: LatLon[]; note?: string; allowGap?: number };

interface RouteSpec {
  name: string;
  start?: LatLon;
  segments: SegmentRef[];
}

interface WaypointSpec {
  name: string;
  lat: number;
  lon: number;
  type: string;
  desc?: string;
}

export interface DocSource {
  name: string;
  gpxFile: string;
  maxGapM?: number;
  routes: RouteSpec[];
  docPlaces?: { bufferM?: number; include?: string[]; exclude?: string[]; rename?: Record<string, string> };
  waypoints?: WaypointSpec[];
}

interface Layers {
  tracks: DocSnapshot;
  huts: DocSnapshot;
  campsites: DocSnapshot;
}

const dist = (a: LatLon, b: LatLon) => haversineDistance(a[0], a[1], b[0], b[1]);
const toLatLon = (p: LonLat): LatLon => [p[1], p[0]];

function lineLength(line: LatLon[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += dist(line[i - 1], line[i]);
  return total;
}

/** Join a feature's parts into one line, greedily from `near` (or its first part). */
export function chainParts(parts: LatLon[][], near?: LatLon): LatLon[] {
  const pool = parts.filter(p => p.length > 0).map(p => [...p]);
  if (pool.length === 0) return [];
  let line: LatLon[];
  if (near) {
    let best = 0;
    let bestD = Infinity;
    let flip = false;
    pool.forEach((p, i) => {
      const ds = dist(near, p[0]);
      const de = dist(near, p[p.length - 1]);
      if (ds < bestD) [best, bestD, flip] = [i, ds, false];
      if (de < bestD) [best, bestD, flip] = [i, de, true];
    });
    line = pool.splice(best, 1)[0];
    if (flip) line.reverse();
  } else {
    line = pool.shift()!;
  }
  while (pool.length > 0) {
    const end = line[line.length - 1];
    const startPt = line[0];
    let best = 0;
    let bestD = Infinity;
    let mode: 'append' | 'append-rev' | 'prepend' | 'prepend-rev' = 'append';
    pool.forEach((p, i) => {
      const options: [number, typeof mode][] = [
        [dist(end, p[0]), 'append'],
        [dist(end, p[p.length - 1]), 'append-rev'],
      ];
      // Only grow backwards when nothing fixed the line's start.
      if (!near) {
        options.push([dist(startPt, p[p.length - 1]), 'prepend'], [dist(startPt, p[0]), 'prepend-rev']);
      }
      for (const [d, m] of options) if (d < bestD) [best, bestD, mode] = [i, d, m];
    });
    const part = pool.splice(best, 1)[0];
    if (mode === 'append') line.push(...part);
    else if (mode === 'append-rev') line.push(...part.reverse());
    else if (mode === 'prepend') line.unshift(...part);
    else line.unshift(...part.reverse());
  }
  return dedupeConsecutive(line);
}

function dedupeConsecutive(line: LatLon[]): LatLon[] {
  return line.filter((p, i) => i === 0 || dist(p, line[i - 1]) > 0.5);
}

function nearestIndex(line: LatLon[], p: LatLon): number {
  let best = 0;
  let bestD = Infinity;
  line.forEach((q, i) => {
    const d = dist(p, q);
    if (d < bestD) [best, bestD] = [i, d];
  });
  return best;
}

function findFeature(tracks: DocSnapshot, ref: { flocId?: string; objectId?: number }): DocFeature {
  const matches = tracks.features.filter(f =>
    ref.objectId !== undefined ? f.objectId === ref.objectId : f.flocId === ref.flocId
  );
  if (matches.length === 0) throw new Error(`no DOC track ${JSON.stringify(ref)}`);
  if (matches.length > 1) {
    throw new Error(
      `DOC track ${JSON.stringify(ref)} is ${matches.length} features (objectIds ${matches.map(m => m.objectId).join(', ')}): name one by objectId`
    );
  }
  return matches[0];
}

interface Piece {
  line: LatLon[];
  label: string;
  allowGap?: number;
}

function orientPart(line: LatLon[], near?: LatLon): LatLon[] {
  if (near && dist(near, line[line.length - 1]) < dist(near, line[0])) return [...line].reverse();
  return line;
}

function resolvePiece(tracks: DocSnapshot, ref: SegmentRef, near?: LatLon): Piece {
  if (typeof ref === 'string') ref = { flocId: ref };
  if ('points' in ref) {
    return {
      line: ref.points.map(p => [p[0], p[1]] as LatLon),
      label: ref.note ?? 'hand-drawn points',
      allowGap: ref.allowGap,
    };
  }
  const feature = findFeature(tracks, ref);
  // A lone `from` is ambiguous (which way does the piece run from there?):
  // it once kept the wrong side of the line. `to` alone is fine, since the
  // piece starts where the route so far ends.
  if (ref.from && !ref.to) {
    throw new Error(
      `${feature.flocId ?? feature.objectId}: give "to" as well as "from" (the vertex where the piece ends)`
    );
  }
  const parts = ref.parts ? ref.parts.map(i => feature.lines[i]) : feature.lines;
  if (parts.some(part => !part)) {
    throw new Error(`${feature.flocId}: no part ${ref.parts} (it has ${feature.lines.length})`);
  }
  // Parts named explicitly are joined in the order given.
  let line = ref.parts
    ? dedupeConsecutive(
        parts.reduce<LatLon[]>(
          // Each named part is turned to continue from the end of the last.
          (acc, l) => acc.concat(orientPart(l.map(toLatLon), acc.length ? acc[acc.length - 1] : (ref.from ?? near))),
          []
        )
      )
    : chainParts(
        parts.map(l => l.map(toLatLon)),
        ref.from ?? near
      );
  if (ref.from || ref.to) {
    const i = ref.from ? nearestIndex(line, ref.from) : 0;
    const j = ref.to ? nearestIndex(line, ref.to) : line.length - 1;
    line = i <= j ? line.slice(i, j + 1) : line.slice(j, i + 1).reverse();
  }
  if (ref.reverse) line = [...line].reverse();
  return { line, label: `${feature.flocId ?? feature.objectId} ${feature.name}`, allowGap: ref.allowGap };
}

/** Assemble one route: orient each piece onto the end of the line so far. */
export function assembleRoute(
  tracks: DocSnapshot,
  route: RouteSpec,
  maxGapM: number
): { line: LatLon[]; joins: { label: string; gapM: number }[] } {
  const out: LatLon[] = [];
  const joins: { label: string; gapM: number }[] = [];
  const refs = route.segments;
  for (let k = 0; k < refs.length; k++) {
    const current = out.length > 0 ? out[out.length - 1] : route.start;
    const piece = resolvePiece(tracks, refs[k], current);
    let line = piece.line;
    const explicit =
      typeof refs[k] === 'object' &&
      refs[k] !== null &&
      ('reverse' in (refs[k] as object) || 'from' in (refs[k] as object) || 'to' in (refs[k] as object));
    if (!explicit && !('points' in (typeof refs[k] === 'object' ? (refs[k] as object) : {}))) {
      if (current) {
        if (dist(current, line[line.length - 1]) < dist(current, line[0])) line = [...line].reverse();
      } else if (k + 1 < refs.length) {
        // No start: point the first piece's end at the next piece.
        const next = resolvePiece(tracks, refs[k + 1]).line;
        const ends = [next[0], next[next.length - 1]];
        const dEnd = Math.min(...ends.map(e => dist(line[line.length - 1], e)));
        const dStart = Math.min(...ends.map(e => dist(line[0], e)));
        if (dStart < dEnd) line = [...line].reverse();
      }
    }
    if (out.length > 0) {
      const gap = dist(out[out.length - 1], line[0]);
      joins.push({ label: piece.label, gapM: Math.round(gap) });
      const limit = piece.allowGap ?? maxGapM;
      if (gap > limit) {
        throw new Error(
          `${route.name}: ${Math.round(gap)} m gap before "${piece.label}" (limit ${limit} m; set allowGap or add points)`
        );
      }
    }
    out.push(...line);
  }
  return { line: dedupeConsecutive(out), joins };
}

/** Insert points so no step is longer than `maxStep` metres. */
export function densify(line: LatLon[], maxStep = 30): LatLon[] {
  const out: LatLon[] = [];
  for (let i = 0; i < line.length; i++) {
    if (i > 0) {
      const a = line[i - 1];
      const b = line[i];
      const steps = Math.ceil(dist(a, b) / maxStep);
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    out.push(line[i]);
  }
  return out;
}

/** Centred moving average over `window` samples (shrinking at the ends). */
export function smooth(values: number[], window = 5): number[] {
  const half = Math.floor(window / 2);
  return values.map((_, i) => {
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(values.length - 1, i + half); j++) {
      sum += values[j];
      n++;
    }
    return sum / n;
  });
}

function xml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function minDistanceToLines(p: LatLon, lines: LatLon[][]): number {
  let best = Infinity;
  for (const line of lines) for (const q of line) best = Math.min(best, dist(p, q));
  return best;
}

async function loadLayers(refresh: boolean): Promise<Layers> {
  const dir = path.join(CACHE, 'doc');
  const age = refresh ? -1 : 30;
  const [tracks, huts, campsites] = await Promise.all([
    loadDocLayer('tracks', dir, age),
    loadDocLayer('huts', dir, age),
    loadDocLayer('campsites', dir, age),
  ]);
  return { tracks, huts, campsites };
}

const DOC_API_FILE = 'doc-api.json';

/**
 * The DOC API's detail for each DOC place: looked up with `api` (and the
 * snapshot rewritten), else read from the committed snapshot, where every
 * place must have an entry (a matched record or a note that there is none),
 * so a build without the key never quietly loses what the API added.
 */
async function docApiDetails(
  dir: string,
  found: { feature: DocFeature; kind: 'hut' | 'campsite'; name: string }[],
  api: DocApi | null
): Promise<Map<string, DocApiPlace>> {
  const file = path.join(dir, DOC_API_FILE);
  let snapshot: DocApiSnapshot;
  if (api) {
    snapshot = { fetchedAt: new Date().toISOString().slice(0, 10), places: {} };
    for (const { feature, kind } of [...found].sort((a, b) =>
      docPlaceKey(a.feature, a.kind).localeCompare(docPlaceKey(b.feature, b.kind))
    )) {
      snapshot.places[docPlaceKey(feature, kind)] = await api.lookup(feature, kind);
    }
    if (found.length > 0) fs.writeFileSync(file, JSON.stringify(snapshot, null, 2) + '\n');
    else if (fs.existsSync(file)) fs.rmSync(file);
  } else if (found.length === 0) {
    return new Map();
  } else {
    if (!fs.existsSync(file)) {
      throw new Error(`no ${DOC_API_FILE}: run with --doc-api (DOC_API_KEY) to look the DOC places up`);
    }
    snapshot = JSON.parse(fs.readFileSync(file, 'utf-8')) as DocApiSnapshot;
    const missing = found.filter(({ feature, kind }) => !(docPlaceKey(feature, kind) in snapshot.places));
    if (missing.length > 0) {
      throw new Error(
        `${DOC_API_FILE} has no entry for ${missing.map(m => `"${m.name}"`).join(', ')}: run with --doc-api (DOC_API_KEY)`
      );
    }
  }
  const out = new Map<string, DocApiPlace>();
  for (const { feature, kind, name } of found) {
    const entry = snapshot.places[docPlaceKey(feature, kind)];
    if (isUnmatched(entry)) {
      console.log(`  DOC API: nothing for ${kind} "${name}" (${entry.unmatched})`);
      continue;
    }
    out.set(docPlaceKey(feature, kind), entry);
    if (entry.status && entry.status !== 'OPEN') {
      console.log(`  DOC API: ${kind} "${name}" is ${entry.status} there, OPEN in the open data`);
    }
    const openCount =
      kind === 'hut'
        ? Number(feature.attrs.WEB_HUT_BUNKS?.match(/^(\d+)/)?.[1] ?? 0)
        : Number(feature.attrs.WEB_NUM_SITES_NON_POWER ?? 0) + Number(feature.attrs.WEB_NUM_SITES_POWER ?? 0);
    if (openCount > 0 && entry.count !== null && openCount !== entry.count) {
      const unit = kind === 'hut' ? 'bunks' : 'sites';
      console.log(
        `  DOC API: ${kind} "${name}" has ${entry.count} ${unit} there, ${openCount} in the open data (the API's used)`
      );
    }
  }
  return out;
}

export async function buildTrail(id: string, layers: Layers, dem: LinzDem, api: DocApi | null = null): Promise<void> {
  const dir = path.join(TRAILS, id);
  const source = JSON.parse(fs.readFileSync(path.join(dir, 'doc-source.json'), 'utf-8')) as DocSource;
  const maxGap = source.maxGapM ?? 80;
  console.log(`\n${id}: ${source.name}`);

  const routes = source.routes.map(route => {
    const { line, joins } = assembleRoute(layers.tracks, route, maxGap);
    const bigJoins = joins.filter(j => j.gapM > 20);
    console.log(
      `  ${route.name}: ${(lineLength(line) / 1000).toFixed(2)} km, ${line.length} vertices` +
        (bigJoins.length ? `; joins over 20 m: ${bigJoins.map(j => `${j.gapM} m before ${j.label}`).join('; ')}` : '')
    );
    const dense = densify(line);
    // What build-trails would warn about: a circuit must close within 0.5 km
    // of where it started, and a doubling back is an extractSpurs or a mistake.
    for (const r of detectSelfRetraces(dense.map(([lat, lon]) => ({ lat, lon })))) {
      console.log(
        `  WARNING ${route.name}: retraces ${r.retraceLengthKm.toFixed(1)} km around km ${r.turnaroundKm.toFixed(1)}` +
          (r.terminal ? ' (terminal: a circuit that does not close, or a route that ends on a spur)' : '')
      );
    }
    return { name: route.name, line: dense };
  });

  // Heights.
  const all = routes.flatMap(r => r.line);
  // Heights for the routes' box; a hand waypoint outside it (a staging town
  // 25 km off) is loaded on its own, since one box spanning both can run to
  // dozens of tiles.
  const lats = all.map(p => p[0]);
  const lons = all.map(p => p[1]);
  const pad = 0.01;
  const placesBuffer = source.docPlaces?.bufferM ?? 400;
  const bbox = {
    west: Math.min(...lons) - pad,
    east: Math.max(...lons) + pad,
    south: Math.min(...lats) - pad,
    north: Math.max(...lats) + pad,
  };
  // The bucket now and then drops a range request: try a tile read again.
  const boxes = [bbox];
  for (const w of source.waypoints ?? []) {
    if (w.lat < bbox.south || w.lat > bbox.north || w.lon < bbox.west || w.lon > bbox.east) {
      boxes.push({ west: w.lon - pad, east: w.lon + pad, south: w.lat - pad, north: w.lat + pad });
    }
  }
  for (const box of boxes) {
    for (let attempt = 1; ; attempt++) {
      try {
        await dem.load(box);
        break;
      } catch (err) {
        if (attempt >= 3) throw err;
        console.log(`  DEM read failed (${(err as Error).message}); retrying`);
        await new Promise(resolve => setTimeout(resolve, 3000 * attempt));
      }
    }
  }
  const height = (p: LatLon): number => {
    const h = dem.at(p[0], p[1]);
    return h === null ? 0 : Math.max(0, h);
  };

  // DOC places near the route.
  const lines = routes.map(r => r.line);
  const include = new Set(source.docPlaces?.include ?? []);
  const exclude = new Set(source.docPlaces?.exclude ?? []);
  const manualNames = new Set((source.waypoints ?? []).map(w => w.name));
  const found: { feature: DocFeature; kind: 'hut' | 'campsite'; name: string; spec: WaypointSpec }[] = [];
  const seenNames = new Set<string>();
  for (const [kind, snapshot] of [
    ['hut', layers.huts],
    ['campsite', layers.campsites],
  ] as const) {
    for (const f of snapshot.features) {
      const p = toLatLon(f.lines[0][0]);
      const named = (set: Set<string>) => set.has(f.name) || set.has(f.rawName);
      const near = named(include) || minDistanceToLines(p, lines) <= placesBuffer;
      const name = source.docPlaces?.rename?.[f.rawName] ?? source.docPlaces?.rename?.[f.name] ?? f.name;
      if (!near || named(exclude) || manualNames.has(name)) continue;
      if (f.attrs.USER_STATUS && f.attrs.USER_STATUS !== 'OPEN') {
        console.log(`  left out ${kind} "${f.name}": DOC status ${f.attrs.USER_STATUS}`);
        continue;
      }
      if (f.attrs.PUBLIC_USE === 'No') continue;
      if (seenNames.has(name)) {
        console.log(`  left out a second DOC record named "${name}"`);
        continue;
      }
      seenNames.add(name);
      found.push({ feature: f, kind, name, spec: { name, lat: p[0], lon: p[1], type: kind } });
    }
  }
  const details = await docApiDetails(dir, found, api);
  const places: WaypointSpec[] = found.map(({ feature, kind, spec }) => ({
    ...spec,
    desc: describeDocPlace(feature, kind, details.get(docPlaceKey(feature, kind))),
  }));
  for (const name of include) {
    if (!places.some(p => p.name === name) && !manualNames.has(name))
      console.warn(`  WARNING: include "${name}" matched no open DOC place`);
  }
  // A hand coordinate far from every route is a typo (a mistyped degree);
  // a staging town 20-40 km off is fine.
  for (const w of source.waypoints ?? []) {
    const away = minDistanceToLines([w.lat, w.lon], lines);
    if (away > 50_000) {
      console.warn(
        `  WARNING waypoint "${w.name}" is ${(away / 1000).toFixed(1)} km from every route: check its coordinate`
      );
    }
  }
  const waypoints = [...places, ...(source.waypoints ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  console.log(`  waypoints: ${places.length} from DOC, ${(source.waypoints ?? []).length} by hand`);

  const fetched = layers.tracks.fetchedAt.slice(0, 10);
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<gpx version="1.1" creator="${xml(`tracknotes build-doc-trail.ts from DOC open data (${DOC_ATTRIBUTION}, CC BY 4.0, fetched ${fetched}); ${LINZ_DEM_ATTRIBUTION}`)}" xmlns="http://www.topografix.com/GPX/1/1">`,
    `  <metadata><name>${xml(source.name)}</name></metadata>`,
  ];
  for (const w of waypoints) {
    out.push(
      `  <wpt lat="${w.lat.toFixed(6)}" lon="${w.lon.toFixed(6)}"><ele>${height([w.lat, w.lon]).toFixed(1)}</ele><name>${xml(w.name)}</name>` +
        (w.desc ? `<desc>${xml(w.desc)}</desc>` : '') +
        `<type>${xml(w.type)}</type></wpt>`
    );
  }
  for (const route of routes) {
    const elevations = smooth(route.line.map(height));
    out.push(`  <trk><name>${xml(route.name)}</name><trkseg>`);
    route.line.forEach((p, i) => {
      out.push(
        `    <trkpt lat="${p[0].toFixed(6)}" lon="${p[1].toFixed(6)}"><ele>${elevations[i].toFixed(1)}</ele></trkpt>`
      );
    });
    out.push('  </trkseg></trk>');
  }
  out.push('</gpx>', '');
  fs.writeFileSync(path.join(dir, source.gpxFile), out.join('\n'));
  const climb = routes.map(r => {
    const e = smooth(r.line.map(height));
    let up = 0;
    let down = 0;
    for (let i = 1; i < e.length; i++) {
      const d = e[i] - e[i - 1];
      if (d > 0) up += d;
      else down -= d;
    }
    return `${r.name} +${Math.round(up)} / -${Math.round(down)} m, high ${Math.round(Math.max(...e))} m`;
  });
  console.log(`  wrote ${source.gpxFile}: ${climb.join('; ')}`);
}

function listFind(layers: Layers, pattern: RegExp): void {
  const hits = layers.tracks.features.filter(f => pattern.test(f.name) || (f.flocId && pattern.test(f.flocId)));
  for (const f of hits.sort((a, b) => (a.flocId ?? '').localeCompare(b.flocId ?? ''))) {
    printTrack(f);
    printParts(f);
  }
  console.log(`${hits.length} segments`);
}

function printTrack(f: DocFeature): void {
  const line = chainParts(f.lines.map(l => l.map(toLatLon)));
  const a = line[0];
  const b = line[line.length - 1];
  console.log(
    `${f.flocId ?? '-'}\tobjectId ${f.objectId}\t${(lineLength(line) / 1000).toFixed(2)} km\t${f.lines.length} part(s)\t` +
      `${a[0].toFixed(5)},${a[1].toFixed(5)} → ${b[0].toFixed(5)},${b[1].toFixed(5)}\t${f.subType ?? ''}\t${f.attrs.USER_STATUS ?? ''}\t${f.name}`
  );
}

function printParts(f: DocFeature): void {
  if (f.lines.length < 2) return;
  f.lines.forEach((part, i) => {
    const line = part.map(toLatLon);
    const a = line[0];
    const b = line[line.length - 1];
    console.log(
      `    part ${i}: ${(lineLength(line) / 1000).toFixed(2)} km  ${a[0].toFixed(5)},${a[1].toFixed(5)} → ${b[0].toFixed(5)},${b[1].toFixed(5)}`
    );
  });
}

function listNear(layers: Layers, lat: number, lon: number, km: number): void {
  const p: LatLon = [lat, lon];
  console.log('Tracks:');
  for (const f of layers.tracks.features) {
    if (f.lines.some(l => l.some(q => dist(p, toLatLon(q)) <= km * 1000))) {
      printTrack(f);
      printParts(f);
    }
  }
  for (const [label, snap] of [
    ['Huts', layers.huts],
    ['Campsites', layers.campsites],
  ] as const) {
    console.log(`${label}:`);
    for (const f of snap.features) {
      const q = toLatLon(f.lines[0][0]);
      if (dist(p, q) <= km * 1000) {
        console.log(
          `  ${f.name}\t${q[0].toFixed(5)},${q[1].toFixed(5)}\t${f.subType ?? ''}\t${f.attrs.USER_STATUS ?? ''}\t${f.attrs.WEB_HUT_BUNKS ?? f.attrs.WEB_NUM_SITES_NON_POWER ?? ''}`
        );
      }
    }
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const refresh = args.includes('--refresh');
  const api = args.includes('--doc-api')
    ? new DocApi(docApiKeyFromEnv(), path.join(CACHE, 'doc-api'), refresh ? -1 : 30)
    : null;
  const layers = await loadLayers(refresh);
  const findAt = args.indexOf('--find');
  if (findAt >= 0) return listFind(layers, new RegExp(args[findAt + 1], 'i'));
  const nearAt = args.indexOf('--near');
  if (nearAt >= 0) {
    const [lat, lon, km] = args[nearAt + 1].split(',').map(Number);
    return listNear(layers, lat, lon, km);
  }
  const ids = args.includes('--all')
    ? fs.readdirSync(TRAILS).filter(d => fs.existsSync(path.join(TRAILS, d, 'doc-source.json')))
    : args.filter(a => !a.startsWith('--'));
  if (ids.length === 0) {
    console.error(
      'Usage: tsx scripts/build-doc-trail.ts <trail-id>... | --all | --find <regex> | --near <lat,lon,km> [--refresh] [--doc-api]'
    );
    process.exit(1);
  }
  const dem = new LinzDem(await loadLinzDemIndex(path.join(CACHE, 'linz-dem-8m-index.json')));
  let failed = 0;
  for (const id of ids) {
    try {
      await buildTrail(id, layers, dem, api);
    } catch (err) {
      failed++;
      console.error(`  FAILED ${id}: ${(err as Error).message}`);
    }
  }
  if (failed) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
