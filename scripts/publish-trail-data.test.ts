import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  describeDiff,
  gitHead,
  gitIsAncestor,
  holdTrails,
  localDataProblems,
  main,
  parseArgs,
  rollbacks,
  trackFileProblems,
} from './publish-trail-data.js';
import { buildTrackFile } from '../src/lib/track-file.js';
import { buildCatalog, diffCatalogs, digestTrailFile, type MobileIndexEntry } from './lib/trail-data-catalog.js';

function trailFile(id: string, extra: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    JSON.stringify({ config: { id }, waypoints: [], track: { points: [{ lat: 0, lon: 0 }] }, ...extra })
  );
}

function indexFor(files: Record<string, Buffer>): MobileIndexEntry[] {
  return Object.entries(files).map(([id, bytes]) => ({
    id,
    name: id,
    shortName: id,
    lengthKm: 10,
    dataVersion: '2026-10-06',
    updatedAt: '2026-10-06T00:00:00.000Z',
    ...digestTrailFile(bytes),
  }));
}

describe('parseArgs', () => {
  it('reads the flags and refuses anything else', () => {
    expect(parseArgs([])).toEqual({ all: false, dryRun: false, check: false, force: false, remove: [], hold: [] });
    expect(parseArgs(['--dry-run', '--all'])).toEqual({
      all: true,
      dryRun: true,
      check: false,
      force: false,
      remove: [],
      hold: [],
    });
    expect(parseArgs(['--check']).check).toBe(true);
    expect(parseArgs(['--force']).force).toBe(true);
    expect(() => parseArgs(['--yes'])).toThrow(/Unknown argument/);
  });

  it('collects --remove ids, and requires one', () => {
    expect(parseArgs(['--remove', 'heysen', '--remove=aawt', '--dry-run']).remove).toEqual(['heysen', 'aawt']);
    expect(() => parseArgs(['--remove'])).toThrow(/requires a trail id/);
    expect(() => parseArgs(['--remove', '--force'])).toThrow(/requires a trail id/);
  });

  it('collects --hold ids, and requires one', () => {
    expect(parseArgs(['--hold', 'three_passes', '--hold=heysen']).hold).toEqual(['three_passes', 'heysen']);
    expect(() => parseArgs(['--hold'])).toThrow(/requires a trail id/);
    expect(() => parseArgs(['--hold', '--dry-run'])).toThrow(/requires a trail id/);
  });
});

describe('holdTrails', () => {
  const files = { heysen: trailFile('heysen'), aawt: trailFile('aawt'), three_passes: trailFile('three_passes') };
  const local = buildCatalog(indexFor(files), new Date('2026-11-06T00:00:00Z'), null);
  const live = buildCatalog(
    indexFor({ heysen: trailFile('heysen', { old: true }), aawt: trailFile('aawt') }),
    new Date('2026-11-01T00:00:00Z'),
    null
  );

  it('leaves a new trail out and a live one as it is live, publishing the rest', () => {
    const { catalog, unknown } = holdTrails(local, live, ['three_passes', 'heysen']);
    expect(unknown).toEqual([]);
    expect(catalog.trails.map(trail => trail.id)).toEqual(['heysen', 'aawt']);
    expect(catalog.trails[0]).toEqual(live.trails.find(trail => trail.id === 'heysen'));
    // Nothing held means nothing differs from the live catalog.
    expect(diffCatalogs(catalog, live)).toMatchObject({ added: [], removed: [], changed: [] });
  });

  it('is the local catalog untouched without --hold, and names held ids it does not have', () => {
    expect(holdTrails(local, live, []).catalog).toBe(local);
    expect(holdTrails(local, live, ['thre_passes']).unknown).toEqual(['thre_passes']);
  });
});

describe('git helpers', () => {
  // Best-effort by design: where git or the repository is unavailable these
  // answer null, and the publish only warns.
  const head = gitHead();

  it.skipIf(head === null)('reads HEAD and answers ancestry', () => {
    expect(head).toMatch(/^[0-9a-f]{40,64}$/);
    expect(gitIsAncestor(head!, head!)).toBe(true);
    expect(gitIsAncestor('0'.repeat(head!.length), head!)).toBeNull();
  });
});

describe('localDataProblems', () => {
  const files = { a: trailFile('a'), b: trailFile('b') };

  it('passes when the index describes the files exactly', () => {
    expect(localDataProblems(indexFor(files), id => files[id as 'a' | 'b'])).toEqual([]);
  });

  it('fails a file whose bytes the index does not match', () => {
    const index = indexFor(files);
    const edited = { ...files, b: trailFile('b', { extra: 1 }) };
    const problems = localDataProblems(index, id => edited[id as 'a' | 'b']);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^b\.json: index\.json says md5/);
  });

  it('fails a missing file, a file that is another trail, and a reserved id', () => {
    expect(localDataProblems(indexFor(files), id => (id === 'a' ? files.a : undefined))).toEqual([
      'b.json: listed in index.json but missing',
    ]);
    const swapped = { a: trailFile('b') };
    expect(localDataProblems(indexFor(swapped), () => swapped.a)[0]).toMatch(/config\.id/);
    const reserved = { u_mine: trailFile('u_mine') };
    expect(localDataProblems(indexFor(reserved), () => reserved.u_mine)[0]).toMatch(/reserved/);
  });
});

describe('describeDiff', () => {
  it('names each trail that differs and how', () => {
    const [a, b] = indexFor({ a: trailFile('a'), b: trailFile('b') });
    const live = buildCatalog([a, b], new Date());
    const local = buildCatalog(
      [
        { ...a, name: 'A walk' },
        { ...b, id: 'c' },
      ],
      new Date()
    );
    const lines = describeDiff(diffCatalogs(local, live), local, live);
    expect(lines).toEqual([
      expect.stringMatching(/^ {2}\+ c: new/),
      '  ~ a: name "a" -> "A walk"',
      '  - b: in the live catalog, not in index.json',
    ]);
  });
});

describe('rollbacks', () => {
  it('names a trail whose live copy is newer and different, and nothing else', () => {
    const [a, b] = indexFor({ a: trailFile('a'), b: trailFile('b') });
    const newer = { ...a, updatedAt: '2026-10-07T00:00:00.000Z', md5: 'f'.repeat(32) };
    const live = buildCatalog([newer, b], new Date());
    expect(rollbacks(buildCatalog([a, b], new Date()), live)).toEqual([
      '  a: live 2026-10-07T00:00:00.000Z, local 2026-10-06T00:00:00.000Z',
    ]);
    expect(rollbacks(buildCatalog([newer, b], new Date()), buildCatalog([a, b], new Date()))).toEqual([]);
    expect(rollbacks(buildCatalog([a], new Date()), null)).toEqual([]);
  });
});

describe('trackFileProblems', () => {
  const track = (id: string): Buffer =>
    Buffer.from(
      JSON.stringify(
        buildTrackFile(id, {
          track: {
            points: [
              { lat: 0, lon: 0, ele: 1, dist: 0 },
              { lat: 0, lon: 0.01, ele: 2, dist: 1.1 },
            ],
          },
          waypoints: [{ id: 'w_1', trackIndex: 1 }],
        })
      )
    );
  const catalogFor = (tracks: Record<string, Buffer>) =>
    buildCatalog(
      indexFor(Object.fromEntries(Object.keys(tracks).map(id => [id, trailFile(id)]))).map(entry => {
        const digest = digestTrailFile(tracks[entry.id]);
        return { ...entry, trackMd5: digest.md5, trackBytes: digest.bytes };
      }),
      new Date('2026-10-06T00:00:00Z')
    ).trails;

  it('passes the files the index describes', () => {
    const tracks = { alpha: track('alpha'), beta: track('beta') };
    expect(trackFileProblems(catalogFor(tracks), id => tracks[id as keyof typeof tracks])).toEqual([]);
  });

  it('names a track that was never built in this checkout', () => {
    const tracks = { alpha: track('alpha') };
    expect(trackFileProblems(catalogFor(tracks), () => undefined)).toEqual([
      'alpha.track.json: not built in this checkout',
    ]);
  });

  it('refuses a file left over from another build', () => {
    const tracks = { alpha: track('alpha') };
    const stale = Buffer.from(tracks.alpha.toString('utf-8').replace('1.1', '1.2'));
    expect(trackFileProblems(catalogFor(tracks), () => stale)[0]).toMatch(/^alpha\.track\.json: index\.json says md5 /);
  });

  it("refuses bytes that match the index but are not that trail's track", () => {
    const notJson = { alpha: Buffer.from('{') };
    expect(trackFileProblems(catalogFor(notJson), () => notJson.alpha)[0]).toMatch(/not valid JSON/);
    const other = { alpha: track('beta') };
    expect(trackFileProblems(catalogFor(other), () => other.alpha)).toEqual([
      'alpha.track.json: not a track file for "alpha"',
    ]);
    const trail = { alpha: trailFile('alpha') };
    expect(trackFileProblems(catalogFor(trail), () => trail.alpha)).toEqual([
      'alpha.track.json: not a track file for "alpha"',
    ]);
  });
});

describe('describeDiff track fields', () => {
  it('names a track file gained and one lost', () => {
    const files = { alpha: trailFile('alpha') };
    const plain = buildCatalog(indexFor(files), new Date('2026-10-06T00:00:00Z'));
    const tracked = buildCatalog(
      indexFor(files).map(entry => ({ ...entry, trackMd5: 'c'.repeat(32), trackBytes: 9 })),
      new Date('2026-10-06T00:00:00Z')
    );
    const gained = describeDiff(diffCatalogs(tracked, plain), tracked, plain);
    expect(gained[0]).toContain('trackKey undefined -> "alpha.track.cccccccccccc.json"');
    const lost = describeDiff(diffCatalogs(plain, tracked), plain, tracked);
    expect(lost[0]).toContain('trackKey "alpha.track.cccccccccccc.json" -> undefined');
  });
});

describe('main --dry-run without built track files', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('prints the plan and what the publish would stop on, and exits 0', async () => {
    // No live catalog (404), so every committed trail and its track is due; and
    // a checkout that never ran the build: an empty track directory.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 404 }))
    );
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args) => void lines.push(args.join(' ')));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'no-track-files-'));

    try {
      expect(await main(['--dry-run'], { trackFilesDir: empty })).toBe(0);
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }

    const out = lines.join('\n');
    expect(out).toMatch(/Note: the publish itself would stop here/);
    expect(out).toMatch(/cdt\.track\.json: not built in this checkout/);
    expect(out).toMatch(/Would upload \d+ trail file\(s\) .* and \d+ track file\(s\)/);
    expect(out).toMatch(/would put trails\/v1\/cdt\.track\.[0-9a-f]{12}\.json/);
    expect(out).toMatch(/would put trails\/v1\/catalog\.json \(last\)/);
    expect(errors).not.toHaveBeenCalled();
  });
});
