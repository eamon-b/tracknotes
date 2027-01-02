/**
 * What the closure check reads from DOC: the open/closed status of its open
 * tracks, huts and campsites layers (ArcGIS, no key), and its API's alerts
 * (`x-api-key`). Every read either returns everything or throws: a short page,
 * an unexpected shape or an empty list is an error, because the caller reports
 * a failed source as "not checked" and must never mistake one for "no change".
 *
 * Runs on Node's type stripping, so it imports by `.ts` path and no package.
 */

import * as fs from 'fs';
import * as path from 'path';
import { DOC_API_BASE, DOC_LAYERS, DOC_SERVICES, type DocLayer } from './doc-endpoints.ts';

/** NZTM eastings and northings, metres. */
export type XY = [number, number];

export interface StatusRow {
  flocId: string;
  name: string;
  /** DOC's `USER_STATUS`: `OPEN`, `CLSD`, and rarely `INIT`, `REMD`, `OPEN TSI`. */
  status: string;
  assetId: number | null;
  lines: XY[][];
}

export type AlertKind = 'tracks' | 'huts' | 'campsites';

export interface DocAlert {
  heading: string;
  detail: string;
  displayDate: string;
}

export interface AlertRow {
  assetId: string;
  name: string;
  alerts: DocAlert[];
}

export interface ApiTrack {
  assetId: string;
  name: string;
  lines: XY[][];
}

export interface FetchDeps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  /** Where unchanged layers and the API's track list are kept between runs. */
  cacheDir: string;
  now: () => number;
  /** When to give up on the source being read, so that a hang at DOC still ends in a report. */
  deadline?: number;
}

export const realDeps = (cacheDir: string): FetchDeps => ({
  fetch: (...args) => fetch(...args),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  cacheDir,
  now: () => Date.now(),
});

const USER_AGENT = 'trail-closure-check/1.0';
/** Between requests to one host: a run makes about ten in all. */
const PAUSE_MS = 1000;
const ATTEMPTS = 4;
const TIMEOUT_MS = 60_000;

/** GET JSON with retries on a network error, 429 or 5xx. Errors name the path and status, never a header or the body. */
export async function getJson(url: string, deps: FetchDeps, headers: Record<string, string> = {}): Promise<unknown> {
  const where = new URL(url).pathname;
  let last = '';
  for (let attempt = 1; ; attempt++) {
    const left = () => (deps.deadline ?? Infinity) - deps.now();
    await deps.sleep(Math.min(attempt === 1 ? PAUSE_MS : 5000 * 2 ** (attempt - 2), Math.max(0, left())));
    if (left() <= 0) throw new Error(`${where} was given up on, out of time${last ? `: it ${last}` : ''}`);
    let problem: string;
    let final = false;
    try {
      const res = await deps.fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, ...headers },
        // The key must never follow a redirect to another host.
        redirect: 'error',
        signal: AbortSignal.timeout(Math.min(TIMEOUT_MS, left())),
      });
      if (res.ok) {
        const text = await res.text();
        try {
          return JSON.parse(text) as unknown;
        } catch {
          problem = 'answered something that is not JSON';
        }
      } else {
        problem = `answered HTTP ${res.status}`;
        final = res.status < 500 && res.status !== 429;
      }
    } catch (err) {
      problem = `could not be reached (${(err as Error).name})`;
    }
    if (final || attempt >= ATTEMPTS) throw new Error(`${where} ${problem}`);
    last = problem;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isXY = (v: unknown): v is XY => Array.isArray(v) && typeof v[0] === 'number' && typeof v[1] === 'number';
const kindOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'a list' : typeof v);

/** ArcGIS answers an error as HTTP 200 with an `error` object. */
async function arcgis(url: string, deps: FetchDeps): Promise<Record<string, unknown>> {
  const body = await getJson(url, deps);
  if (!isRecord(body) || 'error' in body) throw new Error(`${new URL(url).pathname} answered an ArcGIS error`);
  return body;
}

export function parseStatusRow(feature: unknown, layer: DocLayer): { objectId: number; row: StatusRow } {
  const a = isRecord(feature) ? feature.attributes : undefined;
  const g = isRecord(feature) ? feature.geometry : undefined;
  const bad = (what: string): never => {
    throw new Error(`DOC's ${layer} layer has changed shape: ${what}`);
  };
  if (!isRecord(a)) return bad('a feature without attributes');
  if (typeof a.OBJECTID !== 'number') return bad('no OBJECTID');
  if (typeof a.FlocID !== 'string' || a.FlocID === '') return bad('no FlocID');
  if (a.CharName2 !== 'USER_STATUS') return bad('CharName2 is not USER_STATUS');
  let lines: XY[][] | null = null;
  if (isRecord(g) && Array.isArray(g.paths) && g.paths.every(p => Array.isArray(p) && p.every(isXY))) {
    lines = g.paths as XY[][];
  } else if (isRecord(g) && typeof g.x === 'number' && typeof g.y === 'number') {
    lines = [[[g.x, g.y]]];
  }
  if (!lines) return bad('a feature without a line or point');
  return {
    objectId: a.OBJECTID,
    row: {
      flocId: a.FlocID,
      name: typeof a.TechObjectName === 'string' ? a.TechObjectName.trim() : a.FlocID,
      // Kept as DOC has it, so a status not seen before is reported, never read as open.
      status: typeof a.CharValue2 === 'string' && a.CharValue2.trim() !== '' ? a.CharValue2.trim() : 'no status',
      assetId: typeof a.SortField === 'number' ? a.SortField : null,
      lines,
    },
  };
}

const PAGE = 2000;

/**
 * A whole open layer. DOC republishes the layers about weekly, so the rows are
 * cached with the layer's own edit date and re-read only when it has moved.
 */
export async function readStatusLayer(
  layer: DocLayer,
  deps: FetchDeps
): Promise<{ rows: StatusRow[]; editedAt: string }> {
  const base = `${DOC_SERVICES}/${DOC_LAYERS[layer]}/FeatureServer/0`;
  const meta = await arcgis(`${base}?f=json`, deps);
  const edited = isRecord(meta.editingInfo) ? meta.editingInfo.dataLastEditDate : undefined;
  if (typeof edited !== 'number') throw new Error(`DOC's ${layer} layer no longer gives its edit date`);
  const editedAt = new Date(edited).toISOString();

  const file = path.join(deps.cacheDir, `${layer}.json`);
  const cached = readCache<{ editedAt: string; rows: StatusRow[] }>(file);
  if (cached?.editedAt === editedAt && Array.isArray(cached.rows) && cached.rows.length > 0) return cached;

  const { count } = await arcgis(`${base}/query?where=1%3D1&returnCountOnly=true&f=json`, deps);
  if (typeof count !== 'number' || count === 0) throw new Error(`DOC's ${layer} layer says it is empty`);
  const rows = new Map<number, StatusRow>();
  for (let offset = 0; offset < count; offset += PAGE) {
    const params = new URLSearchParams({
      where: '1=1',
      outFields: 'OBJECTID,FlocID,TechObjectName,SortField,CharName2,CharValue2',
      orderByFields: 'OBJECTID',
      resultOffset: String(offset),
      resultRecordCount: String(PAGE),
      geometryPrecision: '0',
      f: 'json',
    });
    // Lines to 10 m: enough to tell which route one lies on, a fraction of the bytes.
    if (layer === 'tracks') params.set('maxAllowableOffset', '10');
    const page = await arcgis(`${base}/query?${params}`, deps);
    if (!Array.isArray(page.features)) throw new Error(`DOC's ${layer} layer answered no features`);
    for (const feature of page.features) {
      const { objectId, row } = parseStatusRow(feature, layer);
      rows.set(objectId, row);
    }
  }
  if (rows.size !== count) throw new Error(`DOC's ${layer} layer gave ${rows.size} of its ${count} features`);
  const out = { editedAt, rows: [...rows.values()] };
  writeCache(file, out);
  return out;
}

/** `/v1/tracks/alerts`, `/v2/huts/alerts` or `/v2/campsites/alerts`, checked against the shape other clients rely on. */
export function parseAlertRows(body: unknown, kind: AlertKind): AlertRow[] {
  const bad = (what: string): never => {
    throw new Error(`DOC's ${kind} alerts are not in the expected shape: ${what}`);
  };
  if (!Array.isArray(body)) return bad(`${kindOf(body)}, not a list`);
  // Hundreds of places carry an alert on any day, so none at all is a fault.
  if (body.length === 0) return bad('an empty list');
  return body.map((row: unknown, i) => {
    if (!isRecord(row)) return bad(`row ${i} is ${kindOf(row)}`);
    const wanted = kind === 'tracks' ? 'string' : 'number';
    if (typeof row.assetId !== wanted || row.assetId === '') return bad(`row ${i} assetId is ${kindOf(row.assetId)}`);
    if (typeof row.name !== 'string') return bad(`row ${i} name is ${kindOf(row.name)}`);
    if (!Array.isArray(row.alerts)) return bad(`row ${i} alerts is ${kindOf(row.alerts)}`);
    const alerts = row.alerts.map((alert: unknown, j): DocAlert => {
      if (!isRecord(alert)) return bad(`row ${i} alert ${j} is ${kindOf(alert)}`);
      const field = (name: string): string => {
        const v = alert[name];
        if (typeof v === 'string') return v;
        // Present but null is an alert without that part; a missing field is a changed API.
        if (v === null) return '';
        return bad(`row ${i} alert ${j} ${name} is ${kindOf(v)}`);
      };
      const out = { heading: field('heading'), detail: field('detail'), displayDate: field('displayDate') };
      return out.heading.trim() || out.detail.trim() ? out : bad(`row ${i} alert ${j} has no text`);
    });
    return { assetId: String(row.assetId), name: row.name, alerts };
  });
}

const inNewZealand = ([x, y]: XY) => x > 900_000 && x < 2_600_000 && y > 4_000_000 && y < 7_000_000;

/** `/v1/tracks`: each API track's id, name and line, in NZTM (the API's default). */
export function parseApiTracks(body: unknown): ApiTrack[] {
  const bad = (what: string): never => {
    throw new Error(`DOC's track list is not in the expected shape: ${what}`);
  };
  if (!Array.isArray(body)) return bad(`${kindOf(body)}, not a list`);
  if (body.length === 0) return bad('an empty list');
  let without = 0;
  const tracks = body.map((row: unknown, i): ApiTrack => {
    if (!isRecord(row)) return bad(`row ${i} is ${kindOf(row)}`);
    if (typeof row.assetId !== 'string' || row.assetId === '') return bad(`row ${i} assetId is ${kindOf(row.assetId)}`);
    if (typeof row.name !== 'string') return bad(`row ${i} name is ${kindOf(row.name)}`);
    const line = row.line ?? [];
    if (!Array.isArray(line)) return bad(`row ${i} line is ${kindOf(line)}`);
    // One part, or a list of parts: other clients have met both.
    const lines = (line.length > 0 && isXY(line[0]) ? [line] : line) as unknown[];
    for (const part of lines) {
      if (!Array.isArray(part) || !part.every(isXY)) return bad(`row ${i} line is not a list of [x, y] points`);
      if (!(part as XY[]).every(inNewZealand)) return bad(`row ${i} line is not in NZTM`);
    }
    if (lines.length === 0) without++;
    return { assetId: row.assetId, name: row.name, lines: lines as XY[][] };
  });
  if (without > tracks.length / 5) return bad(`${without} of ${tracks.length} tracks have no line`);
  return tracks;
}

const ALERT_PATHS: Record<AlertKind, string> = {
  tracks: '/v1/tracks/alerts',
  huts: '/v2/huts/alerts',
  campsites: '/v2/campsites/alerts',
};

export async function readAlerts(kind: AlertKind, key: string, deps: FetchDeps): Promise<AlertRow[]> {
  return parseAlertRows(await getJson(`${DOC_API_BASE}${ALERT_PATHS[kind]}`, deps, { 'x-api-key': key }), kind);
}

/** The API's tracks, whose ids are not the open data's. Cached for a week: it is large, and lines rarely move. */
export async function readApiTracks(key: string, deps: FetchDeps): Promise<ApiTrack[]> {
  const file = path.join(deps.cacheDir, 'api-tracks.json');
  const cached = readCache<{ fetchedAt: number; tracks: ApiTrack[] }>(file);
  if (cached && deps.now() - cached.fetchedAt < 7 * 86_400_000) return cached.tracks;
  const tracks = parseApiTracks(await getJson(`${DOC_API_BASE}/v1/tracks?mode=line`, deps, { 'x-api-key': key }));
  writeCache(file, { fetchedAt: deps.now(), tracks });
  return tracks;
}

/** A cache file, or null when it is missing or unreadable: it is only ever a saving. */
export function readCache<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as T;
  } catch {
    return null;
  }
}

export function writeCache(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}
