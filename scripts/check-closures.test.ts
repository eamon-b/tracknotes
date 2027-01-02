// @vitest-environment node
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadTrails, readSources, watchPlaces, watchTracks, type WatchedTrail } from './check-closures';
import { findIssue, publish } from './lib/closure-issue';
import {
  acceptResults,
  alertHash,
  baselineJson,
  buildReport,
  MISSING,
  planIssue,
  quoted,
  readMarker,
  reportMarkdown,
  type Baseline,
  type Results,
  type State,
} from './lib/closure-report';
import { datedSentence, trailSentences } from './lib/closure-sentences';
import { parseAlertRows, parseApiTracks, type FetchDeps, type StatusRow, type XY } from './lib/closure-sources';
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
    Campsites: [feature(1, 'KEPLERTK-CS01', 'OPEN', { x, y }, 88)],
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
      return Response.json(url.searchParams.has('returnCountOnly') ? { count: features.length } : { features });
    };
    return {
      calls,
      cacheDir,
      sleep: async () => {},
      now: () => TODAY,
      fetch: (async (input: string, init: { headers: Record<string, string> }) => {
        const url = new URL(input);
        calls.push({ url, headers: init.headers });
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
const read = (entries: Record<string, ReturnType<typeof entry>> = {}) => ({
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
      comment: expect.stringContaining('1 new'),
    });
    expect(planIssue(issue(body), closed(), 'run')).toMatchObject({ action: 'update', reopen: false, comment: null });
  });

  it('does not take a failed read for a resolved finding', () => {
    const body = bodyOf(planIssue(null, closed('A'), 'run'));
    const failed = report(results({ tracks: { state: 'failed', reason: 'x' } }), was).report;
    expect(planIssue(issue(body), failed, 'run').action).toBe('none');
  });

  it('keeps its marker within the size GitHub takes', () => {
    const long = Object.fromEntries(
      Array.from({ length: 900 }, (_, i) => [`T${i}`, { ...entry('CLSD'), name: 'x'.repeat(300) }])
    );
    const body = bodyOf(planIssue(null, report(results({ tracks: read(long) }), was).report, 'run'));
    expect(body.length).toBeLessThan(65_536);
    expect(readMarker(body)?.tracks).toHaveLength(900);
  });

  it("takes only the workflow's own issue, and writes to no other", async () => {
    const body = bodyOf(planIssue(null, closed('A'), 'run'));
    const calls: string[] = [];
    const github = {
      token: 't',
      repo: 'o/r',
      fetch: (async (url: string, init: { method: string }) => {
        calls.push(`${init.method} ${new URL(url).pathname}`);
        return Response.json([
          { number: 9, state: 'open', body, user: { login: 'someone' } },
          { number: 5, state: 'closed', body, user: { login: 'github-actions[bot]' } },
        ]);
      }) as unknown as typeof fetch,
    };
    const found = await findIssue(github);
    expect(found).toEqual({ number: 5, open: false, body });
    expect(await publish(planIssue(found, closed('A', 'B'), 'run'), github)).toBe(
      'Updated #5 and reopened it, with a comment.'
    );
    expect(calls.slice(1)).toEqual(['POST /repos/o/r/issues/5/comments', 'PATCH /repos/o/r/issues/5']);
  });
});
