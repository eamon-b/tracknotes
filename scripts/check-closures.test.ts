// @vitest-environment node
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { check, loadTrails, readSources, watchPlaces, watchTracks, type WatchedTrail } from './check-closures';
import { publish } from './lib/closure-issue';
import {
  acceptResults,
  alertHash,
  baselineJson,
  buildReport,
  MISSING,
  planIssue,
  quoted,
  readMarker,
  plainText,
  reportMarkdown,
  sentenceItems,
  type Baseline,
  type Entries,
  type Item,
  type Report,
  type Results,
  type State,
} from './lib/closure-report';
import { datedSentence, trailSentences } from './lib/closure-sentences';
import {
  getJson,
  parseAlertRows,
  parseApiTracks,
  type FetchDeps,
  type StatusRow,
  type XY,
} from './lib/closure-sources';
import { toNztm } from './lib/nztm';

const TODAY = Date.UTC(2027, 0, 2);
const due = (text: string, today = TODAY) => datedSentence(text, today, 60);

describe('dated sentences', () => {
  it('ages an "as of" sentence from the 1st of its month', () => {
    const text = 'As of December 2026 the hut is closed for repairs.';
    expect(due(text)).toMatchObject({ checked: '2026-12-01', ageDays: 32, overdue: null });
    expect(due(text, Date.UTC(2027, 1, 1))).toMatchObject({ overdue: 'age' });
  });

  it('is due on the day it names, whatever its age', () => {
    const text = 'As of December 2026 the reserve is closed until 10 January 2027.';
    expect(due(text)).toMatchObject({ next: '2027-01-10', overdue: null });
    expect(due(text, Date.UTC(2027, 0, 10))).toMatchObject({ passed: '2027-01-10', overdue: 'named date' });
  });

  it('reads the start of a range, and an "until" in the month it was checked', () => {
    expect(due('As of December 2026 PWS lists 5–18 April 2027 as the next closure.')).toMatchObject({
      next: '2027-04-05',
    });
    expect(due('Closed, reopening between 15 and 30 April 2027.')).toMatchObject({ checked: null, next: '2027-04-15' });
    expect(due('As of December 2026 it is closed until December 2026.')).toMatchObject({ overdue: 'named date' });
  });

  it('does not count a named day the sentence already looked past', () => {
    const text = 'Parking is limited until December 2026 (no end had been posted as of 31 December 2026).';
    expect(due(text)).toMatchObject({ checked: '2026-12-31', passed: null, overdue: null });
  });

  const day = (iso: string) => Date.parse(iso);
  const dueFrom = (text: string, from: string, by: string) => {
    expect(due(text, day(from) - 86_400_000), `${text} before ${from}`).toMatchObject({ overdue: null, next: from });
    expect(due(text, day(from)), `${text} on ${from}`).toMatchObject({
      passed: from,
      overdue: 'named date',
      ...JSON.parse(by),
    });
  };
  const over = (month: string | null) => JSON.stringify({ monthOver: month });

  it('is due on the 1st of an "until" month, and again when it is over', () => {
    const text =
      'As of December 2026 NSW National Parks list the caves reserve as closed for repairs until March 2027, with the track closed at its boundary.';
    // Day by day, past the 60 days that make it due by age as well
    const on = (iso: string) => due(text, day(iso));
    expect(on('2027-01-29')).toMatchObject({ overdue: null, next: '2027-03-01' });
    expect(on('2027-02-28')).toMatchObject({ overdue: 'age', next: '2027-03-01' });
    expect(on('2027-03-01')).toMatchObject({ passed: '2027-03-01', monthOver: null, overdue: 'named date' });
    expect(on('2027-03-31')).toMatchObject({ passed: '2027-03-01', monthOver: null, next: '2027-04-01' });
    expect(on('2027-04-01')).toMatchObject({ passed: '2027-04-01', monthOver: '2027-03', next: null });
    dueFrom('The track is closed until at least March 2027.', '2027-03-01', over(null));
    dueFrom('The track is closed until early March 2027.', '2027-03-01', over(null));
  });

  it('is due only once the month is over when it says late in it', () => {
    // Te Araroa's Parawai Lodge and Boielles Campsite
    const text =
      'DOC does not expect the road to reopen until later in January 2027 (alert last reviewed 21 December 2026).';
    expect(due(text)).toMatchObject({ checked: '2026-12-21', passed: null, next: '2027-02-01', overdue: null });
    dueFrom(text, '2027-02-01', over('2027-01'));
    for (const late of ['late', 'late in', 'later in', 'the end of', 'end of', 'at least late', 'late-'])
      dueFrom(`The hut is closed until ${late} January 2027.`.replace('- ', '-'), '2027-02-01', over('2027-01'));
    dueFrom('The bridge is out, reopening at the end of 2027-01.', '2027-02-01', over('2027-01'));
    dueFrom('As of December 2026 it is closed until late December 2026.', '2027-01-01', over('2026-12'));
    dueFrom('Closed until the end of 10 January 2027.', '2027-01-10', over(null));
    // "Late" in a month already past is history, not something to wait for
    expect(due('The hut closed in late November 2026.')).toMatchObject({ passed: null, next: null });
  });

  it('is due when the month it was checked in is over', () => {
    for (const month of ['later in January 2027', 'January 2027'])
      dueFrom(
        `As of 2 January 2027, a slip has closed Ōtaki Gorge Road, and DOC does not expect it to reopen until ${month}.`,
        '2027-02-01',
        over('2027-01')
      );
    // Written on the last day of the month, it has looked past it
    const written = (on: number) => `As of ${on} January 2027 the road is closed until January 2027.`;
    expect(due(written(30), day('2027-02-01'))).toMatchObject({ passed: '2027-02-01' });
    expect(due(written(31), day('2027-02-01'))).toMatchObject({ passed: null, next: null, overdue: null });
  });

  it('leaves out history, opening hours and undated text', () => {
    expect(due('The bridge was built when the viaduct was first closed in 2013.')).toBeNull();
    expect(due('Hours as published in 2026: Mon-Tue 12:00-16:00, Wed closed.')).toBeNull();
    expect(due('Sections may be closed when there is avalanche hazard.')).toBeNull();
    expect(due('The road reopened in July 2026 after storm repairs.')).toBeNull();
  });

  it("takes a waypoint's own check date, and lists a text once per place", () => {
    const description = 'The campground was closed for construction in 2026. Checked 2026-09.';
    const waypoint = { name: 'Camp', description };
    const trail = { config: { id: 't' }, waypoints: [waypoint], offTrailWaypoints: [waypoint] };
    expect(trailSentences(trail, TODAY, 60)).toMatchObject([{ where: 'Camp', checked: '2026-09-01', overdue: 'age' }]);
  });

  it('misses no "As of <month> <year>" in the committed trails', () => {
    const root = path.resolve(import.meta.dirname, '..');
    const { sentences, count, watched } = loadTrails(root, TODAY, 60);
    const files = fs.readdirSync(path.join(root, 'mobile/assets/trails')).filter(f => f !== 'index.json');
    expect(count).toBe(files.length);
    expect(watched.map(t => t.id)).toContain('te_araroa');
    const prose = files.map(f => fs.readFileSync(path.join(root, 'mobile/assets/trails', f), 'utf-8')).join();
    const written = new Set(prose.match(/As of [A-Z][a-z]+ 20\d\d[^."]*/g) ?? []);
    for (const text of written) expect(sentences.some(s => s.text.includes(text.trim()))).toBe(true);
  });
});

// A straight route 4 km due north, on NZTM's central meridian so that grid north is north
const ORIGIN = { lat: -45, lon: 173 };
const o = toNztm(ORIGIN.lat, ORIGIN.lon);
const at = (east: number, north: number): XY => [o.x + east, o.y + north];
const trail = (over: Partial<WatchedTrail> = {}): WatchedTrail => ({
  id: 'kepler',
  routes: { track: { points: [ORIGIN, { lat: -44.964, lon: 173 }] } },
  flocIds: ['KEPLERTK-TK01'],
  places: [],
  ...over,
});
const row = (flocId: string, status: string, line: XY[], assetId: number | null = null): StatusRow => ({
  flocId,
  name: flocId,
  status,
  assetId,
  lines: [line],
});

describe('what is watched', () => {
  it('takes tracks along the route and kin beside it, not ones that cross it', () => {
    const entries = watchTracks(
      [
        row('KEPLERTK-TK01', 'OPEN', [at(0, 0), at(0, 2000)]),
        row('OTHER-TK01', 'CLSD', [at(20, 1000), at(20, 2000)]),
        row('CROSSING-TK01', 'CLSD', [at(-2000, 1000), at(2000, 1000)]),
        row('KEPLERTK-TK09', 'CLSD', [at(2000, 0), at(4000, 0)]),
        row('KEPLERTK-TK10', 'CLSD', [at(90_000, 0), at(95_000, 0)]),
      ],
      [trail()]
    );
    expect(Object.keys(entries).sort()).toEqual(['KEPLERTK-TK01', 'KEPLERTK-TK09', 'OTHER-TK01']);
    expect(entries['KEPLERTK-TK09']).toMatchObject({ nearby: true, status: 'CLSD' });
  });

  it('leaves out a track that only crosses a route, squarely or at a slant', () => {
    // 100 m shared at a right angle, about 150 m at 40 degrees
    const square = [at(-2000, 1000), at(2000, 1000)];
    const slant = [
      at(-2000, 1000 - 2000 * Math.tan((50 * Math.PI) / 180)),
      at(2000, 1000 + 2000 * Math.tan((50 * Math.PI) / 180)),
    ];
    const long = [at(0, -9000), at(0, 9000)];
    const route = trail({
      flocIds: [],
      routes: {
        track: {
          points: [
            { lat: -45.08, lon: 173 },
            { lat: -44.92, lon: 173 },
          ],
        },
      },
    });
    expect(watchTracks([row('X', 'CLSD', square), row('Y', 'CLSD', slant)], [route])).toEqual({});
    expect(watchTracks([row('Z', 'CLSD', long)], [route])).toHaveProperty('Z');
  });

  it('takes a track that shares a few hundred metres with a route', () => {
    // As the Ohinetonga Walk does with Te Araroa: about 280 m of 2.8 km, then away from it
    const loop = [at(10, 1000), at(10, 1280), at(2500, 1280)];
    expect(watchTracks([row('LOOP-TK01', 'CLSD', loop)], [trail({ flocIds: [] })])).toHaveProperty('LOOP-TK01');
  });

  it('keeps an accepted place when DOC closes it and draws it somewhere else', () => {
    const was = { name: 'X', status: 'OPEN', trails: 'kepler' };
    const moved = watchTracks([row('X-TK01', 'CLSD', [at(120, 0), at(120, 2000)])], [trail({ flocIds: [] })], {
      'X-TK01': was,
    });
    expect(moved['X-TK01']).toMatchObject({ status: 'CLSD', trails: 'kepler', moved: true });
    const hut = watchPlaces([row('H', 'CLSD', [at(450, 500)], 7)], 'hut', [trail()], { H: was });
    expect(hut.entries.H).toMatchObject({ status: 'CLSD', trails: 'kepler' });
    expect(hut.byAsset.get('7')).toEqual(['kepler']);
  });

  it('names a hut that has gone from the data', () => {
    const was = { H: { name: 'Hut', status: 'OPEN', trails: 'kepler' } };
    expect(watchPlaces([row('A', 'OPEN', [at(0, 0)], 1)], 'hut', [trail()], was).entries.H.status).toBe(MISSING);
  });

  it('keeps the closed one of two huts with one id, in either order', () => {
    const rows = [row('H', 'CLSD', [at(0, 500)], 1), row('H', 'OPEN', [at(0, 500)], 1)];
    for (const order of [rows, [...rows].reverse()]) {
      expect(watchPlaces(order, 'hut', [trail()]).entries.H.status).toBe('CLSD + OPEN');
    }
  });

  it('names a track that has gone from the data, from the recipe or the baseline', () => {
    const accepted = { 'GONE-TK01': { name: 'Gone', status: 'OPEN', trails: 'te_araroa' } };
    const entries = watchTracks([row('X-TK01', 'OPEN', [at(0, 0), at(0, 900)])], [trail()], accepted);
    expect(entries['KEPLERTK-TK01'].status).toBe(MISSING);
    expect(entries['GONE-TK01']).toMatchObject({ status: MISSING, trails: 'te_araroa' });
  });

  it('keeps both statuses of an id two features share', () => {
    const line = [at(0, 0), at(0, 900)];
    const entries = watchTracks([row('KEPLERTK-TK01', 'OPEN', line), row('KEPLERTK-TK01', 'CLSD', line)], [trail()]);
    expect(entries['KEPLERTK-TK01'].status).toBe('CLSD + OPEN');
  });

  it('takes huts on the route or in its DOC API snapshot', () => {
    const huts = [
      row('A', 'OPEN', [at(300, 500)], 1),
      row('B', 'CLSD', [at(3000, 0)], 2),
      row('C', 'OPEN', [at(3000, 0)], 3),
    ];
    const { entries, byAsset } = watchPlaces(huts, 'hut', [trail({ places: [{ kind: 'hut', assetId: '2' }] })]);
    expect(Object.keys(entries)).toEqual(['A', 'B']);
    expect([...byAsset.keys()].sort()).toEqual(['1', '2']);
  });
});

describe('reading DOC', () => {
  let cacheDir: string;
  beforeEach(() => void (cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'closures-'))));
  afterEach(() => fs.rmSync(cacheDir, { recursive: true }));

  const feature = (id: number, flocId: string, status: string, geometry: unknown, assetId = id) => ({
    attributes: {
      OBJECTID: id,
      FlocID: flocId,
      TechObjectName: flocId,
      SortField: assetId,
      CharName2: 'USER_STATUS',
      CharValue2: status,
    },
    geometry,
  });
  const line = { paths: [[at(0, 0), at(0, 2000)]] };
  const [x, y] = at(0, 100);
  const layers: Record<string, unknown[]> = {
    Tracks: [feature(1, 'KEPLERTK-TK01', 'OPEN', line)],
    Huts: [feature(1, 'KEPLERTK-HT01', 'OPEN', { x, y }, 77)],
    Campsites: [
      feature(1, 'KEPLERTK-CS01', 'OPEN', { x, y }, 88),
      feature(2, 'FAR-CS01', 'OPEN', { x: x + 50_000, y }, 5),
    ],
  };
  const alert = { displayDate: '1 December 2026', heading: 'Bridge out', detail: '<p>Use the ford.</p>' };
  const api: Record<string, unknown> = {
    '/v1/tracks/alerts': [{ assetId: 'uuid-1', name: 'Kepler Track', alerts: [alert] }],
    '/v1/tracks': [{ assetId: 'uuid-1', name: 'Kepler Track', line: [[at(0, 0), at(0, 2000)]] }],
    '/v2/huts/alerts': [{ assetId: 77, name: 'Luxmore Hut', alerts: [alert] }],
    '/v2/campsites/alerts': [{ assetId: 5, name: 'Elsewhere', alerts: [alert] }],
  };

  interface Call {
    url: URL;
    headers: Record<string, string>;
    redirect?: string;
    signal?: AbortSignal;
  }
  /** DOC, with `broken` answering in place of a path that contains its key. */
  function doc(broken: Record<string, () => Response> = {}): FetchDeps & { calls: Call[] } {
    const calls: Call[] = [];
    const answer = (url: URL): Response => {
      for (const [part, respond] of Object.entries(broken)) if (url.href.includes(part)) return respond();
      if (url.hostname === 'api.doc.govt.nz') return Response.json(api[url.pathname]);
      const features = layers[url.pathname.match(/DOC_(\w+?)_Open_Data/)![1]];
      if (!url.pathname.endsWith('/query'))
        return Response.json({ editingInfo: { dataLastEditDate: 1_798_063_453_822 } });
      if (url.searchParams.has('returnCountOnly')) return Response.json({ count: features.length });
      const [from, size] = ['resultOffset', 'resultRecordCount'].map(k => Number(url.searchParams.get(k)));
      return Response.json({ features: features.slice(from, from + size) });
    };
    return {
      calls,
      cacheDir,
      sleep: async () => {},
      now: () => TODAY,
      fetch: (async (input: string, init: Omit<Call, 'url'>) => {
        const url = new URL(input);
        calls.push({ ...init, url });
        return answer(url);
      }) as unknown as typeof fetch,
    };
  }
  const none: Baseline = { note: '', sources: {} };

  it('reads the open layers without a key and never calls the API', async () => {
    const deps = doc();
    const results = await readSources([trail()], none, undefined, deps);
    expect(results.tracks).toMatchObject({ state: 'read', entries: { 'KEPLERTK-TK01': { status: 'OPEN' } } });
    expect(results['track-alerts']).toEqual({ state: 'no-key' });
    expect(deps.calls.every(c => c.url.hostname === 'services1.arcgis.com')).toBe(true);
  });

  it('downloads a layer again only once DOC has edited it', async () => {
    await readSources([trail()], none, undefined, doc());
    const again = doc();
    const results = await readSources([trail()], none, undefined, again);
    expect(results.tracks.state).toBe('read');
    expect(again.calls).toHaveLength(3);
  });

  it('downloads it again once its edit date moves', async () => {
    await readSources([trail()], none, undefined, doc());
    const meta = () => Response.json({ editingInfo: { dataLastEditDate: 1_799_000_000_000 } });
    const again = doc({ 'DOC_Tracks_Open_Data/FeatureServer/0?f=json': meta });
    await readSources([trail()], none, undefined, again);
    expect(again.calls.filter(c => c.url.pathname.endsWith('/query')).map(c => c.url.pathname)).toEqual([
      expect.stringContaining('DOC_Tracks'),
      expect.stringContaining('DOC_Tracks'),
    ]);
  });

  it('reads past the first page of a layer', async () => {
    const before = layers.Tracks;
    const filler = Array.from({ length: 2000 }, (_, i) =>
      feature(i + 10, `FAR-TK${i}`, 'OPEN', { paths: [[at(90_000, 0), at(90_000, 9)]] })
    );
    layers.Tracks = [...filler, ...before];
    const results = await readSources([trail()], none, undefined, doc());
    layers.Tracks = before;
    expect(results.tracks).toMatchObject({ entries: { 'KEPLERTK-TK01': { status: 'OPEN' } } });
  });

  it('follows no redirect, sets a time limit, and keeps the key out of every error', async () => {
    const leak = () => {
      throw new Error('request with x-api-key secret-key failed');
    };
    const deps = doc({ 'api.doc.govt.nz': leak });
    const results = await readSources([trail()], none, 'secret-key', deps);
    expect(results['hut-alerts'].state).toBe('failed');
    expect(JSON.stringify(results)).not.toContain('secret-key');
    for (const c of deps.calls) {
      expect(c.redirect).toBe('error');
      expect(c.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it.each([401, 403, 429, 503])('keeps the key out of an HTTP %s error', async status => {
    const respond = () => new Response('secret-key', { status, statusText: 'secret-key' });
    const results = await readSources([trail()], none, 'secret-key', doc({ 'api.doc.govt.nz': respond }));
    expect(results['hut-alerts']).toEqual({ state: 'failed', reason: `/v2/huts/alerts answered HTTP ${status}` });
    expect(JSON.stringify(results)).not.toContain('secret-key');
  });

  it('gives up on a DOC that hangs in time to report it', async () => {
    let clock = TODAY;
    const deps: FetchDeps = {
      cacheDir,
      now: () => clock,
      sleep: async ms => void (clock += ms),
      fetch: (async () => {
        clock += 60_000;
        throw new DOMException('', 'TimeoutError');
      }) as unknown as typeof fetch,
    };
    const results = await readSources([trail()], none, 'k', deps);
    expect(Object.values(results).every(r => r.state === 'failed')).toBe(true);
    expect(results.tracks).toMatchObject({ reason: expect.stringContaining('out of time') });
    expect(clock - TODAY).toBeLessThan(18 * 60_000);
  });

  it('allows a request no longer than its source has left', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await getJson('https://api.doc.govt.nz/v2/huts/alerts', { ...doc(), deadline: TODAY + 5000 });
    expect(timeout).toHaveBeenCalledWith(5000);
    timeout.mockRestore();
  });

  it('reports an alert on a track DOC does not locate, rather than dropping it', async () => {
    const places = Array.from({ length: 9 }, (_, i) => ({
      assetId: `far-${i}`,
      name: 'Far',
      line: [[at(90_000, 0), at(90_000, 9)]],
    }));
    const lost = { assetId: 'lost', name: 'Lost Track', alerts: [{ ...alert, heading: 'CLOSED' }] };
    const answers: Record<string, () => Response> = {
      '/v1/tracks/alerts': () => Response.json([...places.map(p => ({ ...p, alerts: [] })), lost]),
      '/v1/tracks?': () =>
        Response.json([...(api['/v1/tracks'] as object[]), ...places, { assetId: 'lost', name: 'Lost Track' }]),
    };
    const results = await readSources([trail()], none, 'k', doc(answers));
    const { report } = buildReport(results, none, [], { lastRead: {} }, options);
    const text = report.items.find(i => i.source === 'track-alerts')?.text;
    expect(text).toContain('does not locate, so possibly ours');
    expect(text).toContain('Lost Track');
  });

  it('does not take tracks listed without a line for unknown ones', async () => {
    // Under a fifth of all tracks, but most of those with alerts
    const far = Array.from({ length: 9 }, (_, i) => ({
      assetId: `far-${i}`,
      name: 'Far',
      line: [[at(90_000, 0), at(90_000, 9)]],
    }));
    const bare = ['bare-1', 'bare-2'].map(assetId => ({ assetId, name: assetId }));
    const answers: Record<string, () => Response> = {
      '/v1/tracks/alerts': () => Response.json(bare.map(t => ({ ...t, alerts: [alert] }))),
      '/v1/tracks?': () => Response.json([...(api['/v1/tracks'] as object[]), ...far, ...bare]),
    };
    const results = await readSources([trail()], none, 'k', doc(answers));
    expect(results['track-alerts']).toMatchObject({ state: 'read' });
    expect(Object.values((results['track-alerts'] as { entries: object }).entries)).toMatchObject([
      { name: 'bare-1', unplaced: true },
      { name: 'bare-2', unplaced: true },
    ]);
  });

  it("fails when most places with alerts are unknown to DOC's own lists", async () => {
    const renumbered = () => Response.json([{ assetId: 9077, name: 'Luxmore Hut', alerts: [alert] }]);
    const results = await readSources([trail()], none, 'k', doc({ '/v2/huts/alerts': renumbered }));
    expect(results['hut-alerts']).toMatchObject({ state: 'failed', reason: expect.stringContaining('1 of the 1') });
  });

  it('keeps the alerts of an accepted API track that DOC draws somewhere else', async () => {
    const first = await readSources([trail()], none, 'k', doc());
    const accepted = acceptResults(none, first, 'now');
    expect(accepted.sources['track-alerts']?.places).toEqual({ 'uuid-1': 'kepler' });
    fs.rmSync(path.join(cacheDir, 'api-tracks.json'));
    const away = [
      { assetId: 'uuid-1', name: 'Kepler Track', line: [[at(900, 0), at(900, 2000)]] },
      { assetId: 'uuid-2', name: 'Other', line: [[at(0, 0), at(0, 2000)]] },
    ];
    const then = await readSources([trail()], accepted, 'k', doc({ '/v1/tracks?': () => Response.json(away) }));
    expect(Object.values((then['track-alerts'] as { entries: object }).entries)).toMatchObject([{ trails: 'kepler' }]);
  });

  it('tells the workflow when a source failed, and says the key is missing', async () => {
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});
    const env = { GITHUB_OUTPUT: path.join(cacheDir, 'output') };
    const baselineFile = path.join(cacheDir, 'baseline.json');
    await check([], env, doc(), baselineFile);
    await check([], env, doc({ DOC_Huts: () => new Response('', { status: 500 }) }), baselineFile);
    const text = said.mock.calls.flat().join('\n');
    said.mockRestore();
    expect(fs.readFileSync(env.GITHUB_OUTPUT, 'utf-8')).toBe('failed=false\nfailed=true\n');
    expect(text).toContain("Hut alerts, DOC's API: **not checked** (`DOC_API_KEY` is not set); never read");
  });

  it('reads alerts for our places with the key, sent to DOC alone', async () => {
    const deps = doc();
    const results = await readSources([trail()], none, 'k', deps);
    expect(Object.values((results['track-alerts'] as { entries: object }).entries)).toMatchObject([
      { name: 'Kepler Track', status: 'Bridge out', trails: 'kepler' },
    ]);
    expect(Object.keys((results['hut-alerts'] as { entries: object }).entries)).toHaveLength(1);
    expect((results['campsite-alerts'] as { entries: object }).entries).toEqual({});
    for (const c of deps.calls) expect('x-api-key' in c.headers).toBe(c.url.hostname === 'api.doc.govt.nz');
  });

  it.each([
    ['HTTP 503', () => new Response('down', { status: 503 }), 4],
    ['HTTP 403', () => new Response('{}', { status: 403 }), 1],
    ['not JSON', () => new Response('<html>'), 4],
    [
      'could not be reached',
      () => {
        throw new TypeError('fetch failed');
      },
      4,
    ],
  ])('a source that answers %s has failed, and the others are still read', async (reason, respond, tries) => {
    const deps = doc({ DOC_Huts: respond });
    const results = await readSources([trail()], none, 'k', deps);
    expect(results.huts).toMatchObject({ state: 'failed', reason: expect.stringContaining(reason) });
    expect(deps.calls.filter(c => c.url.href.includes('DOC_Huts'))).toHaveLength(tries);
    expect(results.tracks.state).toBe('read');
    // Which hut alerts are ours is not known without the layer
    expect(results['hut-alerts'].state).toBe('failed');
    expect(results['campsite-alerts'].state).toBe('read');
  });

  it('a short, empty or reshaped layer has failed', async () => {
    const short = await readSources(
      [trail()],
      none,
      undefined,
      doc({
        'DOC_Tracks_Open_Data/FeatureServer/0/query?where=1%3D1&returnCountOnly': () => Response.json({ count: 9 }),
      })
    );
    expect(short.tracks).toMatchObject({ state: 'failed', reason: expect.stringContaining('1 of its 9') });
    const error = await readSources(
      [trail()],
      none,
      undefined,
      doc({ DOC_Tracks: () => Response.json({ error: { code: 400 } }) })
    );
    expect(error.tracks).toMatchObject({ state: 'failed', reason: expect.stringContaining('ArcGIS error') });
    layers.Tracks = [{ ...(layers.Tracks[0] as object), attributes: { OBJECTID: 1, FlocID: 'A', CharName2: 'OTHER' } }];
    const reshaped = await readSources([trail()], none, undefined, doc());
    layers.Tracks = [feature(1, 'KEPLERTK-TK01', 'OPEN', line)];
    expect(reshaped.tracks).toMatchObject({ state: 'failed', reason: expect.stringContaining('USER_STATUS') });
  });

  it('refuses an API shape it does not know', () => {
    const good = { assetId: 'a', name: 'n', alerts: [alert] };
    expect(parseAlertRows([good], 'tracks')).toHaveLength(1);
    for (const bad of [
      {},
      [],
      [{ ...good, assetId: 7 }],
      [{ ...good, alerts: undefined }],
      [{ ...good, alerts: [{ heading: 'x', detail: 'y' }] }],
      [{ ...good, alerts: [{ ...alert, heading: null, detail: null }] }],
    ]) {
      expect(() => parseAlertRows(bad, 'tracks')).toThrow(/not in the expected shape/);
    }
    expect(() => parseApiTracks([{ assetId: 'a', name: 'n', line: [[173, -45]] }])).toThrow(/NZTM/);
    expect(() => parseApiTracks([{ assetId: 'a', name: 'n' }])).toThrow(/no line/);
  });
});

const entry = (status: string, trails = 'kepler') => ({ name: 'Track', status, trails });
const read = (entries: Entries = {}) => ({
  state: 'read' as const,
  readAt: '2027-01-02T00:00:00.000Z',
  entries,
});
const results = (over: Partial<Results> = {}): Results => ({
  tracks: read(),
  huts: read(),
  campsites: read(),
  'track-alerts': { state: 'no-key' },
  'hut-alerts': { state: 'no-key' },
  'campsite-alerts': { state: 'no-key' },
  ...over,
});
const baseline = (tracks: Record<string, ReturnType<typeof entry>>): Baseline => ({
  note: 'n',
  sources: { tracks: { acceptedAt: '2026-12-01T00:00:00.000Z', entries: tracks } },
});
const options = { checkedAt: '2027-01-02T00:00:00.000Z', reviewDays: 60, links: {} };
const report = (r: Results, b: Baseline, state: State = { lastRead: {} }) => buildReport(r, b, [], state, options);

describe('the comparison', () => {
  it('says nothing when nothing changed, and reports a closure, a reopening and a vanished track', () => {
    const was = baseline({ A: entry('OPEN'), B: entry('CLSD'), C: entry('OPEN'), D: entry('CLSD') });
    const now = read({ A: entry('CLSD'), B: entry('OPEN'), C: entry(MISSING), D: entry('CLSD'), E: entry('OPEN') });
    const { items } = report(results({ tracks: now }), was).report;
    expect(items.map(i => i.text)).toEqual([
      expect.stringContaining('`OPEN` to `CLSD`'),
      expect.stringContaining('`CLSD` to `OPEN`'),
      expect.stringContaining('Gone from the data'),
    ]);
    expect(report(results({ tracks: read({ D: entry('CLSD') }) }), was).report.items).toEqual([]);
  });

  it('calls a failed source not checked, with its last read, and keeps what it showed', () => {
    const was = baseline({ A: entry('OPEN') });
    const first = report(results({ tracks: read({ A: entry('CLSD') }) }), was);
    const failed = results({ tracks: { state: 'failed', reason: '/x answered HTTP 503' } });
    const second = report(failed, was, first.state).report;
    expect(second).toMatchObject({ failed: true, unread: expect.arrayContaining(['tracks']) });
    expect(second.items[0].key).toBe(first.report.items[0].key);
    const text = reportMarkdown(second);
    expect(text).toContain('**not checked** (`/x answered HTTP 503`); last read 2027-01-02T00:00:00.000Z');
    expect(text).not.toMatch(/no change|\b0 change/i);
    // With no state left, the baseline's date is the last it knows
    expect(reportMarkdown(report(failed, was).report)).toContain("since the baseline's, 2026-12-01");
  });

  it('says once an alert that DOC puts on several places, and never that a lifted one means open', () => {
    const alert = { heading: 'Slip', detail: 'Reviewed on 1 December 2026', displayDate: '' };
    const wording = alertHash(alert);
    expect(alertHash({ ...alert, detail: 'Reviewed on 9 January 2027' })).toBe(wording);
    const two = { [`a:${wording}`]: entry('Slip'), [`b:${wording}`]: entry('Slip', 'routeburn') };
    const fresh = report(results({ 'track-alerts': read(two) }), baseline({})).report;
    expect(fresh.items).toHaveLength(1);
    expect(fresh.items[0].text).toContain('kepler, routeburn');
    const accepted = acceptResults(baseline({}), results({ 'track-alerts': read(two) }), 'now');
    const gone = report(results({ 'track-alerts': read() }), accepted).report;
    expect(gone.items[0].text).toContain('not proof that it is open');
  });

  it('fails when a key that was used is gone, and not when there never was one', () => {
    expect(report(results(), baseline({})).report.failed).toBe(false);
    const used = results({ 'hut-alerts': read({ 'a:1': entry('Slip') }) });
    const { state } = report(used, baseline({}));
    const accepted = acceptResults(baseline({}), used, 'now');
    for (const after of [report(results(), baseline({}), state), report(results(), accepted)]) {
      expect(after.report.failed).toBe(true);
      expect(reportMarkdown(after.report)).toContain('is not set, though these have been read with one before');
    }
  });

  it('reports an accepted alert again once DOC places it on our trail, and not when it stops placing it', () => {
    const placed = results({ 'track-alerts': read({ 'a:1': entry('Slip') }) });
    const unplaced = results({ 'track-alerts': read({ 'a:1': { ...entry('Slip', ''), unplaced: true } }) });
    expect(report(placed, acceptResults(baseline({}), unplaced, 'now')).report.items).toHaveLength(1);
    expect(report(unplaced, acceptResults(baseline({}), placed, 'now')).report.items).toEqual([]);
  });

  it('lets a place leave the watch only by --accept, and only when it is listed open', () => {
    const now = read({ A: { ...entry('OPEN'), moved: true }, B: { ...entry('CLSD'), moved: true } });
    expect(Object.keys(acceptResults(baseline({}), results({ tracks: now }), 'now').sources.tracks!.entries)).toEqual([
      'B',
    ]);
  });

  it('accepts only what was read, and writes a file that reads back', () => {
    const was = baseline({ A: entry('CLSD') });
    const next = acceptResults(
      was,
      results({ tracks: { state: 'failed', reason: 'x' }, huts: read({ H: entry('OPEN') }) }),
      'now'
    );
    expect(next.sources.tracks).toEqual(was.sources.tracks);
    expect(next.sources.huts?.entries).toEqual({ H: entry('OPEN') });
    expect(JSON.parse(baselineJson(next))).toEqual(next);
  });
});

describe('fetched text in Markdown', () => {
  it('cannot link, mention, break out or imitate the marker', () => {
    const text = quoted(
      '<b>Closed</b> `x` @eamon [a](https://evil.example) &lt;!-- closure-check {} --&gt;\n# h\u202e',
      200
    );
    expect(text).toMatch(/^`[^`\n]*`$/);
    expect(text).not.toMatch(/@eamon|<|>|\u202e/);
    expect(readMarker(text)).toBeNull();
  });

  it('loses no text between a < and a > that are not a tag', () => {
    const closed = 'Ford when <2 m. Track CLOSED. Bridge >3 m. If a <b CLOSED c> d';
    expect(plainText(closed)).toBe(closed);
    const wording = (detail: string) => alertHash({ heading: 'h', detail, displayDate: '' });
    expect(wording(closed)).not.toBe(wording(closed.replace('CLOSED', 'open')));
    expect(plainText('<p class="x">Slip<br/>at <a href=\'/y\'>km 3</a></p><!-- a\nb -->')).toBe('Slip at km 3');
  });

  it('cannot give the Actions runner a command', () => {
    expect(quoted('see ##[add-mask]open and ##[error]x', 200)).not.toContain('##[');
  });

  it('is capped, and links only to our own https DOC pages', () => {
    expect([...quoted('x'.repeat(999), 50)]).toHaveLength(52);
    const was = baseline({ A: entry('OPEN') });
    const build = (url: string) =>
      buildReport(
        results({ tracks: read({ A: entry('CLSD') }) }),
        was,
        [],
        { lastRead: {} },
        { ...options, links: { kepler: { name: 'Kepler', url } } }
      ).report.items[0].text;
    expect(build('https://www.doc.govt.nz/kepler/')).toContain('[Kepler](https://www.doc.govt.nz/kepler/)');
    expect(build('http://www.doc.govt.nz/kepler/')).not.toContain('](');
    expect(build('https://www.doc.govt.nz.evil.example/')).not.toContain('](');
  });
});

describe('a dated sentence in the issue', () => {
  const baseline: Baseline = { note: '', sources: {} };
  const on = (text: string, today: string) => {
    const waypoints = [{ name: 'Parawai Lodge', description: text }];
    const sentences = trailSentences({ config: { id: 'te_araroa' }, waypoints }, Date.parse(today), 60);
    return buildReport(results(), baseline, sentences, { lastRead: {} }, options).report;
  };
  const plan = (body: string, report: Report, open = false) => planIssue({ number: 5, open, body }, report, 'run');

  it('is announced on the 1st and once more when the month is over', () => {
    const text = 'The road is closed until March 2027.';
    const first = planIssue(null, on(text, '2027-03-01'), 'run');
    const body = first.action === 'create' ? first.body : '';
    expect(body).toContain('it names 2027-03-01, which has come');
    // Closed by hand: that holds until the month ends
    expect(plan(body, on(text, '2027-03-31')).action).toBe('none');
    const second = plan(body, on(text, '2027-04-01'));
    expect(second).toMatchObject({
      reopen: true,
      comments: [expect.stringContaining('it names 2027-03, which is over')],
    });
    const after = second.action === 'update' ? second.body : '';
    expect(plan(after, on(text, '2027-06-01')).action).toBe('none');
  });

  it('keeps the key it had before month ends counted', () => {
    // As written to #478's marker by the first version: an acknowledged finding must not come back as new
    const on478 = [
      [
        'a5bd38cb813b',
        'cdt',
        'Two Medicine',
        'The front-country campground was closed for construction in 2026 with a temporary backcountry site in its place, per the NPS - check before relying on camping here. 0.1 mi off trail along the trail. Checked 2026-09.',
      ],
      [
        'eeafd1b067af',
        'cdt',
        'Pie Town',
        "The Toaster House, the donation-based hiker house on the corner, is in dispute between sources: a 2024 write-up says it has closed, while 2026 accounts describe it as still open, run by Nita Larronde's children since her death in 2023. Checked 2026-09.",
      ],
      [
        'c7d801d27b8a',
        'hump_ridge',
        'Trail description',
        "DOC closed the Percy Burn and Edwin Burn viaducts in February 2026 for structural deterioration, and the Trust's notice (last reviewed September 2026) says not to cross them: walkers bypass each on an existing alternative track, at the Edwin Burn by a 58 m swing bridge.",
      ],
      [
        'f050785717d0',
        'hump_ridge',
        'Edwin Burn Viaduct',
        'Historic timber tramway viaduct, closed by DOC in February 2026 for structural deterioration: do not cross it.',
      ],
      [
        '1e6ac6fe00a8',
        'hump_ridge',
        'Percy Burn Viaduct',
        'Historic timber tramway viaduct, closed by DOC in February 2026 for structural deterioration: do not cross it.',
      ],
      [
        '350638b33b74',
        'hump_ridge',
        'Sand Hill Viaduct',
        'Historic tramway viaduct on the old Port Craig tramline, open as of April 2026.',
      ],
      [
        '2648998eb213',
        'shikoku',
        'No.12 Shosanji',
        'The temple lodging (shukubo) is closed, confirmed by phone in Sep 2026; camping on the grounds is not permitted.',
      ],
      [
        'eef2e43c27dc',
        'shikoku',
        'Sudachi-an',
        'Pilgrim inn お宿すだち庵 at Nabeiwa, on the route 2.7 km below Temple 12 - the only open lodging between Fujiidera and Kamiyama since the Shosanji shukubo and Nabeiwa-so closed. ¥4,900 room only, ¥5,900 with breakfast, ¥6,900 with dinner, ¥7,900 with both (Oct 2026); cash only.',
      ],
      ['4360e5954b2e', 'shikoku', 'Tamagatoge Rest Stop', 'Water tap (working Nov 2025); toilet closed.'],
      [
        '59090cf49881',
        'te_paki',
        'Trail description',
        "The eastern half, Kapowairua (Spirits Bay) to Pandora, Tapotupotu Bay and Cape Reinga, is not mapped here: DOC's track data and its alert (last reviewed September 2026) list it as closed, as is the Pandora campsite, after storm damage in 2023, so check DOC before planning to walk it; the campgrounds at Kapowairua and Tapotupotu are reached by road.",
      ],
    ];
    for (const [id, trailId, name, description] of on478) {
      const sentences = trailSentences({ config: { id: trailId }, waypoints: [{ name, description }] }, TODAY, 60);
      expect(
        sentenceItems(sentences, 60, {}).map(i => i.key),
        name
      ).toEqual([id]);
    }
    // And one due by the month it names
    const key = (text: string, today: string) => on(text, today).items.map(i => i.key);
    expect(key('The road is closed until March 2027.', '2027-03-01')).toEqual(['4507f40d8db3']);
  });
});

describe('the issue', () => {
  const was = baseline({ A: entry('OPEN'), B: entry('OPEN') });
  const closed = (...ids: string[]) =>
    report(
      results({
        tracks: read({ A: entry('OPEN'), B: entry('OPEN'), ...Object.fromEntries(ids.map(i => [i, entry('CLSD')])) }),
      }),
      was
    ).report;
  const issue = (body: string, open = true) => ({ number: 5, open, body });
  const bodyOf = (plan: ReturnType<typeof planIssue>) => ('body' in plan ? plan.body : '');

  it('is created for the first finding, and left alone while nothing is new', () => {
    expect(planIssue(null, closed(), 'run').action).toBe('none');
    const made = planIssue(null, closed('A'), 'run');
    expect(made.action).toBe('create');
    expect(planIssue(issue(bodyOf(made)), closed('A'), 'run').action).toBe('none');
    expect(planIssue(issue(bodyOf(made), false), closed('A'), 'run').action).toBe('none');
  });

  it('comments and reopens only for something new', () => {
    const body = bodyOf(planIssue(null, closed('A'), 'run'));
    expect(planIssue(issue(body, false), closed('A', 'B'), 'run')).toMatchObject({
      action: 'update',
      reopen: true,
      comments: [expect.stringContaining('1 new')],
    });
    expect(planIssue(issue(body), closed(), 'run')).toMatchObject({ action: 'update', reopen: false, comments: [] });
  });

  it('does not take a failed read for a resolved finding', () => {
    const body = bodyOf(planIssue(null, closed('A'), 'run'));
    const failed = report(results({ tracks: { state: 'failed', reason: 'x' } }), was).report;
    const plan = planIssue(issue(body), failed, 'run');
    // Silently: the body now says tracks were not checked
    expect(plan).toMatchObject({ action: 'update', reopen: false, comments: [] });
    expect(readMarker(bodyOf(plan))?.keys).toEqual(readMarker(body)?.keys);
    expect(bodyOf(plan)).toContain('1 earlier finding(s) still stand but are not shown');
    expect(planIssue(issue(bodyOf(plan)), failed, 'run').action).toBe('none');
  });

  it('still says so of a finding that was announced in a comment', () => {
    const night1 = bodyOf(planIssue(null, closed('A'), 'run'));
    // A is open again, and B closes
    const shut = report(results({ tracks: read({ A: entry('OPEN'), B: entry('CLSD') }) }), was);
    const night2 = planIssue(issue(night1), shut.report, 'run');
    expect(night2).toMatchObject({ comments: [expect.stringContaining('(`B`)')] });
    // The cache is lost, and the tracks are not read
    const unread = results({ tracks: { state: 'failed', reason: 'x' } });
    const failed = report(unread, was).report;
    const night3 = planIssue(issue(bodyOf(night2)), failed, 'run');
    expect(night3).toMatchObject({ action: 'update', reopen: false, comments: [] });
    expect(bodyOf(night3)).toContain('1 earlier finding(s) still stand but are not shown');
    expect(planIssue(issue(bodyOf(night3)), failed, 'run').action).toBe('none');
    // Its text comes back with the tracks, or with the cache alone
    for (const back of [shut.report, report(unread, was, shut.state).report]) {
      const night4 = planIssue(issue(bodyOf(night3)), back, 'run');
      expect(night4).toMatchObject({ action: 'update', comments: [], body: expect.stringContaining('(`B`)') });
      expect(bodyOf(night4)).not.toContain('still stand but are not shown');
    }
  });

  it('lists a finding again after the night its source and the cache were both lost', () => {
    const night1 = bodyOf(planIssue(null, closed('A'), 'run'));
    const hut = results({ tracks: { state: 'failed', reason: 'x' }, huts: read({ H: entry('CLSD') }) });
    const night2 = bodyOf(planIssue(issue(night1), report(hut, was).report, 'run'));
    const again = report(
      results({ tracks: read({ A: entry('CLSD'), B: entry('OPEN') }), huts: read({ H: entry('CLSD') }) }),
      was
    ).report;
    const plan = planIssue(issue(night2), again, 'run');
    expect(plan).toMatchObject({ action: 'update', comments: [] });
    expect(bodyOf(plan)).toContain('(`A`)');
    expect(bodyOf(plan)).not.toContain('**not checked** (`x`)');
    expect(planIssue(issue(bodyOf(plan)), again, 'run').action).toBe('none');
  });

  it('edits without a comment when only what it shows, or what was checked, is out of date', () => {
    const shut = results({ tracks: read({ A: entry('CLSD'), B: entry('OPEN') }) });
    const failed = results({ tracks: { state: 'failed', reason: 'x' } });
    const first = report(shut, was);
    const body = bodyOf(planIssue(null, first.report, 'run'));
    // Its text is still on record, so only "what was checked" differs
    const kept = report(failed, was, first.state).report;
    const unread = planIssue(issue(body), kept, 'run');
    expect(unread).toMatchObject({ action: 'update', comments: [], body: expect.stringContaining('(`A`)') });
    // The source is unread both times, and only the finding's text comes back
    const blank = bodyOf(planIssue(issue(body), report(failed, was).report, 'run'));
    const back = planIssue(issue(blank), kept, 'run');
    expect(back).toMatchObject({ action: 'update', comments: [], body: expect.stringContaining('(`A`)') });
  });

  const many = (n: number): Report => {
    const entries = Object.fromEntries(
      Array.from({ length: n }, (_, i) => [`T${i}`, { ...entry('CLSD'), name: `${'x'.repeat(110)}${i}` }])
    );
    return report(results({ tracks: read(entries) }), was).report;
  };

  /** GitHub holding one issue, written by the workflow. */
  function fakeGitHub(user = 'github-actions[bot]', held: { body: string; open: boolean } | null = null) {
    const calls: string[] = [];
    const comments: string[] = [];
    const answer = (method: string, url: URL, body: Record<string, string>) => {
      calls.push(`${method} ${url.pathname}`);
      if (method === 'GET') {
        return held
          ? [{ number: 5, state: held.open ? 'open' : 'closed', body: held.body, user: { login: user } }]
          : [];
      }
      if (url.pathname.endsWith('/comments')) comments.push(body.body);
      else held = { body: body.body, open: method === 'POST' || body.state === 'open' || held!.open };
      return { number: 5 };
    };
    return {
      calls,
      comments,
      body: () => held?.body ?? '',
      token: 't',
      repo: 'o/r',
      fetch: (async (url: string, init: { method: string; body?: string }) =>
        Response.json(answer(init.method, new URL(url), JSON.parse(init.body ?? '{}')))) as unknown as typeof fetch,
    };
  }

  it('acknowledges no finding it has not listed, however many there are', async () => {
    const big = many(900);
    const github = fakeGitHub();
    await publish(big, github, 'run');
    const written = [github.body(), ...github.comments];
    for (const text of written) expect(text.length).toBeLessThan(65_536);
    const keys = readMarker(github.body())!.keys.tracks;
    const listed = (i: Item) => written.some(text => text.includes(`- ${i.text}`));
    expect(keys).toHaveLength(900);
    expect(big.items.filter(i => keys.includes(i.key) && !listed(i))).toEqual([]);
    // And quiet the next night
    expect(await publish(big, github, 'run')).toContain('No issue change');
    // A body alone claims only what it lists, should the comments then fail
    const alone = bodyOf(planIssue(null, big, 'run'));
    for (const i of big.items)
      expect(readMarker(alone)!.keys.tracks.includes(i.key)).toBe(alone.includes(`- ${i.text}`));
  });

  /** Every finding the issue claims, whose text is in neither its body now nor any comment. */
  const unlisted = (r: Report, github: ReturnType<typeof fakeGitHub>) => {
    const claimed = Object.values(readMarker(github.body())!.keys).flat();
    const written = [github.body(), ...github.comments];
    return r.items.filter(i => claimed.includes(i.key) && !written.some(text => text.includes(`- ${i.text}`)));
  };

  it('moves older findings a flood pushes out of the body into a comment, once', async () => {
    const sentence = (i: number) => ({
      trailId: 'kepler',
      where: `Hut ${i}`,
      text: `Closed ${i}.`,
      checked: '2026-01-01',
      ageDays: 366,
      passed: null,
      monthOver: null,
      next: null,
      overdue: 'age' as const,
    });
    const sentences = Array.from({ length: 10 }, (_, i) => sentence(i));
    const night = (alerts: number) => {
      const entries = Object.fromEntries(Array.from({ length: alerts }, (_, i) => [`a${i}:w${i}`, entry(`Slip ${i}`)]));
      const details = Object.fromEntries(
        Object.keys(entries).map((k, i) => [k, { heading: `Slip ${i}`, detail: 'x'.repeat(900), displayDate: '' }])
      );
      const r = results({ 'track-alerts': { ...read(entries), details } });
      return buildReport(r, was, sentences, { lastRead: {} }, options).report;
    };
    const github = fakeGitHub();
    await publish(night(0), github, 'run');
    expect(github.comments).toEqual([]);
    const flood = night(200);
    await publish(flood, github, 'run');
    expect(github.body()).toContain('more do not fit here**: they are in the comments below');
    expect(unlisted(flood, github)).toEqual([]);
    expect(github.comments.join()).toContain('10 reported earlier and still standing');
    const before = github.comments.length;
    expect(await publish(flood, github, 'run')).toContain('No issue change');
    // One alert more or less does not post the older ones again
    await publish(night(201), github, 'run');
    expect(github.comments.slice(before).join()).not.toContain('reported earlier');
    expect(unlisted(night(201), github)).toEqual([]);
  });

  it('posts what is listed nowhere though nothing is new, and does not reopen for it', async () => {
    const big = many(900);
    const github = fakeGitHub();
    await publish(big, github, 'run');
    // As if the comments had never been recorded
    const body = github.body().replace(/"commented":\[[^\]]*\]/, '"commented":[]');
    expect(readMarker(body)!.commented).toEqual([]);
    const plan = planIssue(issue(body, false), big, 'run');
    expect(plan).toMatchObject({ action: 'update', reopen: false });
    expect(plan.action === 'update' && plan.comments.join()).toContain('reported earlier and still standing');
  });

  it('posts nothing at all when there are too many findings for one issue', async () => {
    const github = fakeGitHub();
    for (let i = 0; i < 2; i++)
      await expect(publish(many(2500), github, 'run')).rejects.toThrow('2500 findings are too many');
    await publish(many(5), github, 'run');
    const posted = github.calls.length;
    for (let i = 0; i < 2; i++) await expect(publish(many(2500), github, 'run')).rejects.toThrow('nothing was posted');
    expect(github.calls.slice(posted).every(c => c.startsWith('GET'))).toBe(true);
    expect(github.comments).toEqual([]);
  });

  it('reads the marker of an issue written before comments were recorded', () => {
    const body = bodyOf(planIssue(null, closed('A'), 'run'));
    const old = body.replace('"commented":[],', '');
    expect(old).not.toBe(body);
    expect(readMarker(old)).toEqual(readMarker(body));
    expect(planIssue(issue(old), closed('A'), 'run').action).toBe('none');
  });

  it("takes only the workflow's own issue, and comments before it edits", async () => {
    const body = bodyOf(planIssue(null, closed('A'), 'run'));
    const ours = fakeGitHub('github-actions[bot]', { body, open: false });
    expect(await publish(closed('A', 'B'), ours, 'run')).toBe('Updated #5 and reopened it, with 1 comment(s).');
    expect(ours.calls.slice(1)).toEqual(['POST /repos/o/r/issues/5/comments', 'PATCH /repos/o/r/issues/5']);
    const theirs = fakeGitHub('someone', { body, open: true });
    expect(await publish(closed('A'), theirs, 'run')).toBe('Created #5.');
  });
});
