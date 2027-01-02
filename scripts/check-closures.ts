/**
 * Have a trail's closures changed? Reads what DOC lists for the tracks, huts
 * and campsites our New Zealand trails use, compares it with what a person
 * last accepted (`data/closure-baseline.json`), and lists the dated closure
 * sentences in every trail's text by age. It changes no trail data: a person
 * rechecks each finding against its source. The nightly *Closure check*
 * workflow runs it and keeps one GitHub issue (`docs/deploys.md`).
 *
 *   npm run check:closures                       report only; touches nothing outside .cache/
 *   npm run check:closures -- --accept           …and record what DOC lists now as the baseline
 *   npm run check:closures -- --review-days 90   when a dated sentence is due (default 60)
 *   npm run check:closures -- --report r.json    …and write the report for --publish
 *   npm run check:closures -- --publish r.json --dry-run   what would be done to the issue, doing nothing
 *   npm run check:closures -- --publish r.json   create or update the issue (the workflow only)
 *
 * `DOC_API_KEY` adds DOC's alerts; without it they are reported as not checked.
 * `--publish` needs `GITHUB_TOKEN` and `GITHUB_REPOSITORY`.
 * Runs on Node's own type stripping (Node 22.18+), with no `npm ci`, so no
 * installed package runs beside the key or the token.
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { publish } from './lib/closure-issue.ts';
import {
  acceptResults,
  alertEntries,
  baselineJson,
  buildReport,
  MISSING,
  planIssue,
  reportMarkdown,
  sentencesMarkdown,
  type Baseline,
  type Entries,
  type Entry,
  type Report,
  type Results,
  type SourceResult,
  type State,
  type TrailLink,
} from './lib/closure-report.ts';
import { RouteIndex, routeLines, type TrailRoutes } from './lib/closure-routes.ts';
import { trailSentences, type DatedSentence, type TrailText } from './lib/closure-sentences.ts';
import {
  readAlerts,
  readApiTracks,
  readCache,
  readStatusLayer,
  realDeps,
  writeCache,
  type FetchDeps,
  type StatusRow,
} from './lib/closure-sources.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(ROOT, 'data/closure-baseline.json');
const CACHE = path.join(ROOT, '.cache/closure-check');
const DEFAULT_REVIEW_DAYS = 60;
/** As for a waypoint in a DOC recipe (`docPlaces.bufferM`). */
const PLACE_M = 400;
/** How long one source may take: six of them, all hanging, still leave the job's 20 minutes time to report. */
const SOURCE_MS = 150_000;
/** How far beside a route a track of the same DOC family is watched. */
const NEARBY_M = 5000;

/** What the check needs to know of one of our New Zealand trails. */
export interface WatchedTrail {
  id: string;
  routes: TrailRoutes;
  /** The DOC tracks its recipe names (`doc-source.json`); none for Te Araroa. */
  flocIds: string[];
  /** The asset ids of its huts and campsites (`doc-api.json`). */
  places: { kind: 'hut' | 'campsite'; assetId: string }[];
}

const family = (flocId: string) => flocId.replace(/-[^-]*$/, '');

/**
 * The DOC tracks to watch: those a recipe names, those any route runs along,
 * and those of a recipe's own families beside the route, so that a closed part
 * we left out (Te Paki's eastern half) is seen to reopen. One DOC no longer
 * lists is an entry of its own, never a silent absence, and an accepted one
 * stays watched however DOC redraws it: a closure may come with a re-route.
 */
export function watchTracks(rows: StatusRow[], trails: WatchedTrail[], accepted: Entries = {}): Entries {
  const lines = trails.map(t => ({ id: t.id, lines: routeLines(t.routes) }));
  const routes = new RouteIndex(lines);
  const region = new RouteIndex(lines, 1000);
  const found = new Map<
    string,
    { name: string; statuses: Set<string>; on: Set<string>; beside: Set<string>; moved: boolean }
  >();
  for (const row of rows) {
    const on = new Set(trails.filter(t => t.flocIds.includes(row.flocId)).map(t => t.id));
    for (const id of routes.along(row.lines)) on.add(id);
    const beside = new Set<string>();
    const kin = trails.filter(t => !on.has(t.id) && t.flocIds.some(f => family(f) === family(row.flocId)));
    if (kin.length > 0) {
      const near = new Set(row.lines.flatMap(l => [l[0], l[l.length - 1]].flatMap(p => [...region.near(p, NEARBY_M)])));
      for (const t of kin) if (near.has(t.id)) beside.add(t.id);
    }
    // Several features can share an id: watch the id with every status it has.
    const entry = found.get(row.flocId) ?? {
      name: row.name,
      statuses: new Set(),
      on: new Set(),
      beside: new Set(),
      moved: false,
    };
    entry.statuses.add(row.status);
    on.forEach(id => entry.on.add(id));
    beside.forEach(id => entry.beside.add(id));
    found.set(row.flocId, entry);
  }
  const entries: Entries = {};
  for (const [flocId, f] of found) {
    const before = accepted[flocId];
    if (before && f.on.size === 0 && !(before.nearby && f.beside.size > 0)) {
      f.moved = true;
      for (const id of trailIds(before)) (before.nearby ? f.beside : f.on).add(id);
    }
    if (f.on.size + f.beside.size === 0) continue;
    const on = [...(f.on.size > 0 ? f.on : f.beside)].sort().join(', ');
    const status = [...f.statuses].sort().join(' + ');
    entries[flocId] = { name: f.name, status, trails: on };
    if (f.on.size === 0) entries[flocId].nearby = true;
    if (f.moved) entries[flocId].moved = true;
  }
  for (const trail of trails) {
    for (const flocId of trail.flocIds) {
      if (!found.has(flocId)) {
        const others = entries[flocId] ? `${entries[flocId].trails}, ` : '';
        entries[flocId] = { name: flocId, status: MISSING, trails: others + trail.id };
      }
    }
  }
  return { ...missing(accepted, new Set(found.keys())), ...entries };
}

const trailIds = (entry: Entry) => entry.trails.split(', ').filter(Boolean);

/** Accepted places that DOC's layer no longer has at all. */
function missing(accepted: Entries, listed: Set<string>): Entries {
  const gone = Object.entries(accepted).filter(([key]) => !listed.has(key));
  return Object.fromEntries(gone.map(([key, entry]) => [key, { ...entry, status: MISSING }]));
}

/** The huts or campsites on our routes, and the trails each API asset id is on. */
export function watchPlaces(
  rows: StatusRow[],
  kind: 'hut' | 'campsite',
  trails: WatchedTrail[],
  accepted: Entries = {}
): { entries: Entries; byAsset: Map<string, string[]> } {
  const routes = new RouteIndex(trails.map(t => ({ id: t.id, lines: routeLines(t.routes) })));
  const entries: Entries = {};
  const byAsset = new Map<string, string[]>();
  for (const t of trails) {
    for (const p of t.places) {
      if (p.kind === kind) byAsset.set(p.assetId, [...(byAsset.get(p.assetId) ?? []), t.id]);
    }
  }
  // Several rows can share an id: watch it with every status it has, as for tracks.
  const statuses = new Map<string, Set<string>>();
  for (const row of rows) statuses.set(row.flocId, (statuses.get(row.flocId) ?? new Set()).add(row.status));
  const on = new Map<string, Set<string>>();
  for (const row of rows) {
    const trailsHere = on.get(row.flocId) ?? new Set<string>();
    for (const id of routes.near(row.lines[0][0], PLACE_M)) trailsHere.add(id);
    if (row.assetId !== null) for (const id of byAsset.get(String(row.assetId)) ?? []) trailsHere.add(id);
    on.set(row.flocId, trailsHere);
  }
  for (const row of rows) {
    const here = [...(on.get(row.flocId) ?? [])].sort();
    const before = accepted[row.flocId];
    const ids = here.length > 0 || !before ? here : trailIds(before);
    if (ids.length === 0) continue;
    const status = [...(statuses.get(row.flocId) ?? [])].sort().join(' + ');
    entries[row.flocId] = {
      name: row.name,
      status,
      trails: ids.join(', '),
      ...(here.length === 0 ? { moved: true } : {}),
    };
    if (row.assetId !== null) {
      const asset = String(row.assetId);
      byAsset.set(asset, [...new Set([...(byAsset.get(asset) ?? []), ...ids])].sort());
    }
  }
  return { entries: { ...missing(accepted, new Set(rows.map(r => r.flocId))), ...entries }, byAsset };
}

/** Read every source. One that fails is a `failed` result; it never throws and never stops the others. */
export async function readSources(
  trails: WatchedTrail[],
  baseline: Baseline,
  key: string | undefined,
  base: FetchDeps
): Promise<Results> {
  const deps = { ...base };
  const attempt = async (read: () => Promise<Omit<Extract<SourceResult, { state: 'read' }>, 'state' | 'readAt'>>) => {
    deps.deadline = deps.now() + SOURCE_MS;
    try {
      const result = await read();
      return { state: 'read' as const, readAt: new Date(deps.now()).toISOString(), ...result };
    } catch (err) {
      return { state: 'failed' as const, reason: (err as Error).message };
    }
  };
  const ofDate = (editedAt: string) => `DOC's data of ${editedAt.slice(0, 10)}`;
  const assets: Partial<Record<'hut' | 'campsite', { watched: Map<string, string[]>; located: Set<string> }>> = {};

  const tracks = await attempt(async () => {
    const { rows, editedAt } = await readStatusLayer('tracks', deps);
    return { entries: watchTracks(rows, trails, baseline.sources.tracks?.entries), note: ofDate(editedAt) };
  });
  const places = (kind: 'hut' | 'campsite') =>
    attempt(async () => {
      const layer = `${kind}s` as const;
      const { rows, editedAt } = await readStatusLayer(layer, deps);
      const { entries, byAsset } = watchPlaces(rows, kind, trails, baseline.sources[layer]?.entries);
      const located = new Set(rows.flatMap(r => (r.assetId === null ? [] : [String(r.assetId)])));
      assets[kind] = { watched: byAsset, located };
      return { entries, note: ofDate(editedAt) };
    });
  const huts = await places('hut');
  const campsites = await places('campsite');

  const noKey = { state: 'no-key' as const };
  if (!key) return { tracks, huts, campsites, 'track-alerts': noKey, 'hut-alerts': noKey, 'campsite-alerts': noKey };

  const placeAlerts = (kind: 'hut' | 'campsite') =>
    attempt(async () => {
      const places = assets[kind];
      if (!places) throw new Error(`the open ${kind}s layer, which says which are ours, could not be read`);
      return alertEntries(await readAlerts(`${kind}s`, key, deps), places.watched, places.located);
    });
  return {
    tracks,
    huts,
    campsites,
    'track-alerts': await attempt(async () => {
      const rows = await readAlerts('tracks', key, deps);
      const apiTracks = await readApiTracks(key, deps);
      const routes = new RouteIndex(trails.map(t => ({ id: t.id, lines: routeLines(t.routes) })));
      const watched = new Map(apiTracks.map(t => [t.assetId, routes.along(t.lines).sort()] as const));
      for (const [id, on] of watched) if (on.length === 0) watched.delete(id);
      if (watched.size === 0) throw new Error("none of DOC's API tracks lies on any of our routes");
      // As for the open layer: an accepted track stays ours however DOC redraws it.
      for (const [id, on] of Object.entries(baseline.sources['track-alerts']?.places ?? {})) {
        if (!watched.has(id)) watched.set(id, on.split(', '));
      }
      const located = new Set(apiTracks.filter(t => t.lines.length > 0).map(t => t.assetId));
      const places = Object.fromEntries([...watched].sort().map(([id, on]) => [id, on.join(', ')]));
      const found = alertEntries(rows, watched, located, new Set(apiTracks.map(t => t.assetId)));
      return { ...found, places, note: `${watched.size} API tracks on our routes` };
    }),
    'hut-alerts': await placeAlerts('hut'),
    'campsite-alerts': await placeAlerts('campsite'),
  };
}

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf-8')) as T;

interface DocSourceFile {
  routes: { segments: (string | { flocId?: string })[] }[];
}

/** Our trails, from the committed bundles the apps ship, so what is checked is what a hiker reads. */
export function loadTrails(
  root: string,
  today: number,
  reviewDays: number
): { watched: WatchedTrail[]; sentences: DatedSentence[]; links: Record<string, TrailLink>; count: number } {
  const bundles = path.join(root, 'mobile/assets/trails');
  const index = readJson<{ id: string; shortName?: string; name: string; country?: string }[]>(
    path.join(bundles, 'index.json')
  );
  const watched: WatchedTrail[] = [];
  const sentences: DatedSentence[] = [];
  const links: Record<string, TrailLink> = {};
  for (const { id, name, shortName, country } of index) {
    const trail = readJson<TrailText & TrailRoutes & { config: { dataSource?: { url?: string } } }>(
      path.join(bundles, `${id}.json`)
    );
    sentences.push(...trailSentences(trail, today, reviewDays));
    links[id] = { name: shortName ?? name, url: trail.config.dataSource?.url };
    if (country !== 'NZ') continue;
    const file = (n: string) => path.join(root, 'data/trails', id, n);
    const source = fs.existsSync(file('doc-source.json')) ? readJson<DocSourceFile>(file('doc-source.json')) : null;
    const api = fs.existsSync(file('doc-api.json'))
      ? readJson<{ places: Record<string, { assetId?: number }> }>(file('doc-api.json'))
      : null;
    const flocIds = (source?.routes ?? []).flatMap(r => r.segments.map(s => (typeof s === 'string' ? s : s.flocId)));
    watched.push({
      id,
      routes: trail,
      flocIds: [...new Set(flocIds.filter((f): f is string => f !== undefined))],
      places: Object.entries(api?.places ?? {})
        .filter(([, place]) => place.assetId !== undefined)
        .map(([k, place]) => ({ kind: k.startsWith('hut:') ? 'hut' : 'campsite', assetId: String(place.assetId) })),
    });
  }
  return { watched, sentences, links, count: index.length };
}

const EMPTY_BASELINE: Baseline = {
  note: 'What DOC listed for our tracks, huts and campsites when a person last accepted it (npm run check:closures -- --accept). The nightly Closure check reports differences from it; it is not trail data and no app reads it.',
  sources: {},
};

/** One run of the check. Where it reads and writes can be given, for its tests. */
export async function check(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  deps: FetchDeps = realDeps(CACHE),
  baselineFile = BASELINE
): Promise<void> {
  const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const reviewDays = Number(option('--review-days') ?? DEFAULT_REVIEW_DAYS);
  if (!Number.isInteger(reviewDays) || reviewDays < 1) throw new Error('--review-days needs a whole number of days');
  const now = new Date(deps.now()).toISOString();
  const { watched, sentences, links, count } = loadTrails(ROOT, deps.now(), reviewDays);
  const baseline = fs.existsSync(baselineFile) ? readJson<Baseline>(baselineFile) : EMPTY_BASELINE;
  const stateFile = path.join(deps.cacheDir, 'state.json');
  const before = readCache<State>(stateFile) ?? { lastRead: {} };

  const results = await readSources(watched, baseline, env.DOC_API_KEY?.trim() || undefined, deps);
  const { report, state } = buildReport(results, baseline, sentences, before, { checkedAt: now, reviewDays, links });
  writeCache(stateFile, state);

  console.log(`## Closure check\n\n${reportMarkdown(report)}\n`);
  console.log(`${sentencesMarkdown(sentences)}\n\nSentences from all ${count} trails; due after ${reviewDays} days.`);
  const reportFile = option('--report');
  if (reportFile) fs.writeFileSync(reportFile, JSON.stringify(report));
  if (args.includes('--accept')) {
    fs.writeFileSync(baselineFile, baselineJson(acceptResults(baseline, results, now)));
    console.log(`\nWrote ${path.relative(ROOT, baselineFile)}.`);
  }
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `failed=${report.failed}\n`);
  // By hand, a source that could not be read is a failed command; the workflow fails after it has published.
  else if (report.failed) process.exitCode = 1;
}

async function publishReport(file: string, dryRun: boolean): Promise<void> {
  const report = readJson<Report>(file);
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run } = process.env;
  const runUrl = repo && run ? `https://github.com/${repo}/actions/runs/${run}` : 'a local run';
  if (dryRun) {
    const plan = planIssue(null, report, runUrl);
    console.log(`Dry run, as if there were no issue yet: ${plan.action}\n`);
    if ('body' in plan) console.log(plan.body);
    return;
  }
  if (!token || !repo) throw new Error('--publish needs GITHUB_TOKEN and GITHUB_REPOSITORY');
  const github = { fetch: (...a: Parameters<typeof fetch>) => fetch(...a), token, repo };
  console.log(await publish(report, github, runUrl));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--publish');
  (at >= 0 ? publishReport(args[at + 1], args.includes('--dry-run')) : check(args)).catch(error => {
    console.error(`check-closures failed: ${(error as Error).message}`);
    process.exitCode = 1;
  });
}
