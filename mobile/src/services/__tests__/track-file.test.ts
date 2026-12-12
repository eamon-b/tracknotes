/**
 * The phone's full-resolution track files (`track-file`), through a fake disk
 * and a fake R2:
 *
 * - the file to use is the one recorded for the copy of the trail asked about:
 *   the live catalog's record when it describes that copy (a track can be
 *   republished for an unchanged trail file), else the phone's own record of a
 *   copy that was published once, and none for a copy that never was;
 * - a trail with the hiker's own waypoints placed in it still gets its track;
 * - after a trail update, the track cached for the old copy is replaced and
 *   files no copy names are deleted (`syncTrackFiles`);
 * - a download lands whole or not at all (size, MD5 and shape checked before
 *   the rename), is single-flight, and replaces the version for an older copy;
 * - a cached file for another copy is never read;
 * - the full-resolution trail is built once per trail object, and an export
 *   that waits for a download gives up on time without cancelling it.
 */

import { createHash } from 'crypto';

import { buildTrackFile } from '@lib/track-file';
import { placeUserWaypoints, type UserWaypoint } from '@lib/user-waypoints';
import { useTrackFileStore } from '../../state/track-file-store';
import type { TrailJson } from '../trail-assets';
import type { CatalogEntry, InstalledTrail, TrailVersionInfo } from '../trail-catalog';
import {
  deleteTrackFile,
  downloadTrackFile,
  fullResolutionTrail,
  isTrackFileWanted,
  readTrackFile,
  resetTrackFilesForTests,
  resolveFullResolutionTrail,
  syncTrackFiles,
  trackFileOnDisk,
  trackFileRef,
  trackFileStatus,
  TrackFileIntegrityError,
  wantTrackFile,
} from '../track-file';
import { File } from 'expo-file-system';

const mockFiles: Record<string, string> = {};
const mockDirs: Record<string, boolean> = {};
const mockRemote: Record<string, string> = {};
/** Downloads wait on this when set, so a test can hold one in flight. */
let mockGate: Promise<void> | null = null;
/** How many times a file's text was read (a parse of megabytes on the phone). */
let mockTextReads = 0;

jest.mock('expo-file-system', () => {
  const { createHash: hash } = jest.requireActual('crypto') as typeof import('crypto');

  function join(args: unknown[]): string {
    const parts: string[] = [];
    for (const a of args) {
      if (typeof a === 'string') parts.push(a.replace('file://', '').replace(/\/$/, ''));
      else if (a && typeof a === 'object' && 'uri' in a) {
        parts.push((a as { uri: string }).uri.replace('file://', '').replace(/\/$/, ''));
      }
    }
    return 'file://' + parts.join('/');
  }
  const parentOf = (uri: string): string => uri.slice(0, uri.lastIndexOf('/'));

  class MockFile {
    uri: string;
    constructor(...args: unknown[]) {
      this.uri = join(args);
    }
    get exists(): boolean {
      return mockFiles[this.uri] !== undefined;
    }
    get name(): string {
      return this.uri.slice(this.uri.lastIndexOf('/') + 1);
    }
    async text(): Promise<string> {
      if (mockFiles[this.uri] === undefined) throw new Error('ENOENT');
      mockTextReads++;
      return mockFiles[this.uri];
    }
    textSync(): string {
      if (mockFiles[this.uri] === undefined) throw new Error('ENOENT');
      return mockFiles[this.uri];
    }
    writeSync(data: string): void {
      if (!mockDirs[parentOf(this.uri)]) throw new Error('ENOENT: parent directory missing');
      mockFiles[this.uri] = data;
    }
    delete(): void {
      if (mockFiles[this.uri] === undefined) throw new Error('ENOENT');
      delete mockFiles[this.uri];
    }
    rename(newName: string): void {
      const target = `${parentOf(this.uri)}/${newName}`;
      if (mockFiles[this.uri] === undefined) throw new Error('rename: source missing');
      if (mockFiles[target] !== undefined) throw new Error('rename: target exists');
      mockFiles[target] = mockFiles[this.uri];
      delete mockFiles[this.uri];
      this.uri = target;
    }
    info(): { exists: boolean; size?: number } {
      const data = mockFiles[this.uri];
      return data === undefined
        ? { exists: false }
        : { exists: true, size: Buffer.byteLength(data) };
    }
    async digest(): Promise<string> {
      const data = mockFiles[this.uri];
      if (data === undefined) throw new Error('digest: cannot read file');
      return hash('md5').update(data).digest('hex');
    }
    static downloadFileAsync = jest.fn(async (url: string, destination: MockFile) => {
      if (mockGate) await mockGate;
      const body = mockRemote[url];
      if (body === undefined) throw new Error(`404 ${url}`);
      destination.writeSync(body);
      return destination;
    });
  }

  class MockDirectory {
    uri: string;
    constructor(...args: unknown[]) {
      this.uri = join(args);
    }
    get exists(): boolean {
      return mockDirs[this.uri] === true;
    }
    create(): void {
      mockDirs[this.uri] = true;
    }
    list(): MockFile[] {
      return Object.keys(mockFiles)
        .filter((uri) => parentOf(uri) === this.uri)
        .map((uri) => new MockFile(uri));
    }
  }

  return {
    __esModule: true,
    File: MockFile,
    Directory: MockDirectory,
    Paths: { document: '/mock/document', cache: '/mock/cache' },
  };
});

// What the app knows about its copies of a trail, set per test.
let mockBaseUrl = 'https://data.example.test/trails/v1';
let mockActive: Record<string, InstalledTrail> = {};
let mockBundled = new Map<string, TrailVersionInfo>();
let mockCatalog: Record<string, CatalogEntry> = {};
/** A catalog has been fetched (it may list nothing a test cares about). */
let mockCatalogFetched = false;

jest.mock('../trail-data-updates', () => ({
  trailDataBaseUrl: () => mockBaseUrl,
  activeDownload: (id: string) => mockActive[id] ?? null,
  bundledVersions: () => mockBundled,
  catalogEntry: (id: string) => mockCatalog[id] ?? null,
  hasCatalog: () => mockCatalogFetched || Object.keys(mockCatalog).length > 0,
  trailDataVersion: (id: string) => mockActive[id]?.md5 ?? mockBundled.get(id)?.md5 ?? null,
}));

const mockDownload = (File as unknown as { downloadFileAsync: jest.Mock }).downloadFileAsync;

const ROOT = 'file:///mock/document/trail-tracks';
const TRAIL_MD5 = 'a'.repeat(32);
const NEWER_TRAIL_MD5 = 'b'.repeat(32);

const md5 = (text: string): string => createHash('md5').update(text).digest('hex');

/** A built trail of `count` points 0.5 km apart, and the phone's copy of it (its two ends). */
function trails(count = 5) {
  const points = Array.from({ length: count }, (_, i) => ({
    lat: -35 - i * 0.004,
    lon: 138.5,
    ele: 100 + i,
    dist: i * 0.5,
  }));
  const waypoints = [
    {
      id: 'w_1',
      name: 'End',
      lat: points[count - 1].lat,
      lon: 138.5,
      type: 'hut',
      totalDistance: points[count - 1].dist,
      trackIndex: count - 1,
    },
  ];
  const built = { track: { points }, waypoints };
  const phone = {
    config: {
      id: 'alpha',
      name: 'Alpha',
      shortName: 'A',
      region: 'R',
      lengthKm: 2,
      direction: { default: 'NOBO', reversed: 'SOBO' },
    },
    track: {
      points: [points[0], points[count - 1]],
      displayPoints: [points[0], points[count - 1]],
      totalDistance: points[count - 1].dist,
      totalAscent: 4,
      totalDescent: 0,
    },
    waypoints,
  } as unknown as TrailJson;
  return { built, phone };
}

/** Publish a track file to the fake R2; returns its body and the fields a record carries. */
function publishTrack(id: string, count = 5) {
  const body = JSON.stringify(buildTrackFile(id, trails(count).built));
  const trackMd5 = md5(body);
  const key = `${id}.track.${trackMd5.slice(0, 12)}.json`;
  mockRemote[`${mockBaseUrl}/${key}`] = body;
  return { body, key, trackMd5, trackBytes: Buffer.byteLength(body) };
}

function bundle(
  id: string,
  trailMd5: string,
  track?: { trackMd5: string; trackBytes: number },
  updatedAt = '2026-11-01T00:00:00.000Z',
) {
  mockBundled.set(id, {
    id,
    name: id,
    shortName: id,
    lengthKm: 2,
    updatedAt,
    md5: trailMd5,
    bytes: 100,
    ...(track ? { trackMd5: track.trackMd5, trackBytes: track.trackBytes } : {}),
  });
}

function catalogEntryFor(
  id: string,
  trailMd5: string,
  track?: { trackMd5: string; trackBytes: number },
  updatedAt = '2026-12-01T00:00:00.000Z',
): CatalogEntry {
  return {
    id,
    name: id,
    shortName: id,
    lengthKm: 2,
    updatedAt,
    md5: trailMd5,
    bytes: 100,
    key: `${id}.${trailMd5.slice(0, 12)}.json`,
    ...(track ? { trackMd5: track.trackMd5, trackBytes: track.trackBytes } : {}),
  };
}

beforeEach(() => {
  for (const key of Object.keys(mockFiles)) delete mockFiles[key];
  for (const key of Object.keys(mockDirs)) delete mockDirs[key];
  for (const key of Object.keys(mockRemote)) delete mockRemote[key];
  mockBaseUrl = 'https://data.example.test/trails/v1';
  mockActive = {};
  mockBundled = new Map();
  mockCatalog = {};
  mockCatalogFetched = false;
  mockTextReads = 0;
  mockGate = null;
  mockDownload.mockClear();
  resetTrackFilesForTests();
  useTrackFileStore.setState({ revision: 0, downloading: {} });
});

/** The track files on the fake disk (not the record of which trails are wanted). */
function trackFilesOnDisk(): string[] {
  return Object.keys(mockFiles).filter((uri) => !uri.endsWith('/wanted.json'));
}

/** The trails recorded as wanted, as the file on the fake disk has them. */
function wantedOnDisk(): string[] {
  const raw = mockFiles[`${ROOT}/wanted.json`];
  return raw ? (JSON.parse(raw) as { trails: string[] }).trails : [];
}

/** Install a newer copy of the trail over the air, as the update pass leaves it. */
function install(id: string, trailMd5: string, track?: { trackMd5: string; trackBytes: number }) {
  const entry = catalogEntryFor(id, trailMd5, track);
  mockActive[id] = { ...entry, file: entry.key };
  mockCatalog[id] = entry;
}

describe('trackFileRef', () => {
  it("is the bundled copy's track before any catalog has been fetched", () => {
    const track = publishTrack('alpha');
    bundle('alpha', TRAIL_MD5, track);
    expect(trackFileRef('alpha')).toEqual({
      key: track.key,
      md5: track.trackMd5,
      bytes: track.trackBytes,
    });
  });

  it("takes the live catalog's track over the phone's own record of the same copy", () => {
    // The track was republished for an unchanged trail file: the bundled index
    // still names the old key, which the bucket cleanup deletes.
    const old = publishTrack('alpha', 5);
    const next = publishTrack('alpha', 7);
    bundle('alpha', TRAIL_MD5, old);
    mockCatalog.alpha = catalogEntryFor('alpha', TRAIL_MD5, next);
    expect(trackFileRef('alpha')?.key).toBe(next.key);

    // And over a download's record of it.
    const entry = catalogEntryFor('alpha', NEWER_TRAIL_MD5, old);
    mockActive.alpha = { ...entry, file: entry.key };
    mockCatalog.alpha = catalogEntryFor('alpha', NEWER_TRAIL_MD5, next);
    expect(trackFileRef('alpha')?.key).toBe(next.key);
  });

  it('has no track when the catalog lists this copy without one', () => {
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
    mockCatalog.alpha = catalogEntryFor('alpha', TRAIL_MD5);
    expect(trackFileRef('alpha')).toBeNull();
    expect(trackFileStatus('alpha')).toEqual({ state: 'unavailable', reason: 'no-track' });
  });

  it("is the active download's once one supersedes the bundle", () => {
    const old = publishTrack('alpha', 5);
    const next = publishTrack('alpha', 7);
    bundle('alpha', TRAIL_MD5, old);
    install('alpha', NEWER_TRAIL_MD5, next);
    expect(trackFileRef('alpha')?.key).toBe(next.key);
  });

  it('reads the catalog for a download recorded before the app knew the fields', () => {
    const track = publishTrack('alpha');
    bundle('alpha', TRAIL_MD5);
    const bare = catalogEntryFor('alpha', NEWER_TRAIL_MD5);
    mockActive.alpha = { ...bare, file: bare.key };
    expect(trackFileRef('alpha')).toBeNull();
    mockCatalog.alpha = catalogEntryFor('alpha', NEWER_TRAIL_MD5, track);
    expect(trackFileRef('alpha')?.key).toBe(track.key);
  });

  it("keeps the phone's own record once the catalog has moved on to a newer copy", () => {
    // Published once, so its track was in the bucket; the update has not landed yet.
    const old = publishTrack('alpha', 5);
    bundle('alpha', TRAIL_MD5, old);
    mockCatalog.alpha = catalogEntryFor('alpha', NEWER_TRAIL_MD5, publishTrack('alpha', 7));
    expect(trackFileRef('alpha')?.key).toBe(old.key);
  });

  it('never takes a track recorded for another copy of the trail', () => {
    bundle('alpha', TRAIL_MD5);
    mockCatalog.alpha = catalogEntryFor('alpha', NEWER_TRAIL_MD5, publishTrack('alpha'));
    expect(trackFileRef('alpha')).toBeNull();
    expect(trackFileStatus('alpha')).toEqual({ state: 'unavailable', reason: 'no-track' });
  });

  it('has no track for a build newer than the last publish, and does not offer a download', () => {
    // The bundled index names a track that was never uploaded.
    bundle('alpha', NEWER_TRAIL_MD5, publishTrack('alpha', 7), '2027-01-10T00:00:00.000Z');
    mockCatalog.alpha = catalogEntryFor('alpha', TRAIL_MD5, publishTrack('alpha', 5));
    expect(trackFileRef('alpha')).toBeNull();
    expect(trackFileStatus('alpha')).toEqual({ state: 'unavailable', reason: 'no-track' });
  });

  it('has no track for a bundled trail the fetched catalog does not list', () => {
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
    mockCatalogFetched = true;
    expect(trackFileRef('alpha')).toBeNull();
  });

  it('answers for the copy an open guide shows, not the one installed since', () => {
    const old = publishTrack('alpha', 5);
    const next = publishTrack('alpha', 7);
    bundle('alpha', TRAIL_MD5, old);
    install('alpha', NEWER_TRAIL_MD5, next);
    expect(trackFileRef('alpha')?.key).toBe(next.key);
    expect(trackFileRef('alpha', TRAIL_MD5)?.key).toBe(old.key);
    expect(trackFileRef('alpha', NEWER_TRAIL_MD5)?.key).toBe(next.key);
    // A copy the phone has no record of: nothing to pair it with.
    expect(trackFileRef('alpha', 'c'.repeat(32))).toBeNull();
    expect(trackFileStatus('alpha', 'c'.repeat(32))).toEqual({
      state: 'unavailable',
      reason: 'no-track',
    });
  });

  it('is null for an import, a community route and an unknown trail', () => {
    expect(trackFileRef('u_abc')).toBeNull();
    expect(trackFileRef('c_AbCdEfGhIjKlMnOp')).toBeNull();
    expect(trackFileRef('nowhere')).toBeNull();
  });
});

describe('downloadTrackFile', () => {
  it('fetches the file, checks it and keeps it under its key', async () => {
    const track = publishTrack('alpha');
    bundle('alpha', TRAIL_MD5, track);
    expect(trackFileStatus('alpha')).toEqual({ state: 'available', bytes: track.trackBytes });

    await downloadTrackFile('alpha');

    expect(mockFiles[`${ROOT}/${track.key}`]).toBe(track.body);
    expect(trackFilesOnDisk()).toEqual([`${ROOT}/${track.key}`]);
    expect(trackFileStatus('alpha')).toEqual({ state: 'cached', bytes: track.trackBytes });
    // Once for the record that it is wanted, once for the file.
    expect(useTrackFileStore.getState().revision).toBe(2);
    expect(useTrackFileStore.getState().downloading).toEqual({});
  });

  it('does not fetch a file that is already on the phone', async () => {
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
    await downloadTrackFile('alpha');
    await downloadTrackFile('alpha');
    expect(mockDownload).toHaveBeenCalledTimes(1);
  });

  it('is single-flight per trail, and says a download is running', async () => {
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
    let open!: () => void;
    mockGate = new Promise((resolve) => (open = resolve));
    const first = downloadTrackFile('alpha');
    const second = downloadTrackFile('alpha');
    expect(second).toBe(first);
    expect(useTrackFileStore.getState().downloading).toEqual({ alpha: true });
    open();
    await first;
    expect(mockDownload).toHaveBeenCalledTimes(1);
  });

  it('leaves nothing behind when the size, the checksum or the shape is wrong', async () => {
    const track = publishTrack('alpha');
    const url = `${mockBaseUrl}/${track.key}`;

    bundle('alpha', TRAIL_MD5, { trackMd5: track.trackMd5, trackBytes: track.trackBytes + 1 });
    await expect(downloadTrackFile('alpha')).rejects.toThrow(/Size mismatch/);

    bundle('alpha', TRAIL_MD5, track);
    mockRemote[url] = track.body.replace('138.5', '138.6');
    await expect(downloadTrackFile('alpha')).rejects.toThrow(TrackFileIntegrityError);

    // The right bytes for the record, but another trail's track.
    const other = JSON.stringify(buildTrackFile('beta', trails().built));
    const otherKey = `alpha.track.${md5(other).slice(0, 12)}.json`;
    mockRemote[`${mockBaseUrl}/${otherKey}`] = other;
    bundle('alpha', TRAIL_MD5, { trackMd5: md5(other), trackBytes: Buffer.byteLength(other) });
    await expect(downloadTrackFile('alpha')).rejects.toThrow(/not this trail's track/);

    expect(trackFilesOnDisk()).toEqual([]);
    expect(useTrackFileStore.getState().downloading).toEqual({});
  });

  it('rejects when the copy in use has no published track, or the build has no data URL', async () => {
    bundle('alpha', TRAIL_MD5);
    await expect(downloadTrackFile('alpha')).rejects.toThrow(/No full-resolution track/);
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
    mockBaseUrl = '';
    // Published, with nowhere to fetch it from: a different answer from "none published".
    expect(trackFileStatus('alpha')).toEqual({ state: 'unavailable', reason: 'no-data-url' });
    await expect(downloadTrackFile('alpha')).rejects.toThrow(/not configured/);
    expect(trackFileStatus('u_abc')).toEqual({ state: 'unavailable', reason: 'import' });
  });

  it('replaces the version kept for an older copy of the trail, and no other trail', async () => {
    const old = publishTrack('alpha', 5);
    bundle('alpha', TRAIL_MD5, old);
    bundle('alpha2', TRAIL_MD5, publishTrack('alpha2'));
    await downloadTrackFile('alpha');
    await downloadTrackFile('alpha2');
    const other = trackFileRef('alpha2')!.key;

    const next = publishTrack('alpha', 7);
    install('alpha', NEWER_TRAIL_MD5, next);
    // The old file is for another copy: on disk, but not this trail's track any more.
    expect(trackFileStatus('alpha').state).toBe('available');
    expect(await readTrackFile('alpha')).toBeNull();

    await downloadTrackFile('alpha');
    expect(trackFilesOnDisk().sort()).toEqual([`${ROOT}/${next.key}`, `${ROOT}/${other}`].sort());
  });
});

describe('readTrackFile and deleteTrackFile', () => {
  it('reads the cached file, and null before it is fetched', async () => {
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
    expect(await readTrackFile('alpha')).toBeNull();
    await downloadTrackFile('alpha');
    expect((await readTrackFile('alpha'))?.points).toHaveLength(20);
  });

  it('deletes a cached file that no longer reads as a track', async () => {
    const track = publishTrack('alpha');
    bundle('alpha', TRAIL_MD5, track);
    await downloadTrackFile('alpha');
    mockFiles[`${ROOT}/${track.key}`] = '{"format":1';
    expect(await readTrackFile('alpha')).toBeNull();
    expect(trackFilesOnDisk()).toEqual([]);
    expect(trackFileStatus('alpha').state).toBe('available');
  });

  it('deletes every version of one trail and tells the UI', async () => {
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
    bundle('beta', TRAIL_MD5, publishTrack('beta'));
    await downloadTrackFile('alpha');
    await downloadTrackFile('beta');
    mockFiles[`${ROOT}/alpha.track.000000000000.json.part`] = 'half';
    const before = useTrackFileStore.getState().revision;

    deleteTrackFile('alpha');

    expect(trackFilesOnDisk()).toEqual([`${ROOT}/${trackFileRef('beta')!.key}`]);
    expect(useTrackFileStore.getState().revision).toBeGreaterThan(before);
    // Nothing to delete: no throw, no bump.
    deleteTrackFile('alpha');
    deleteTrackFile('u_abc');
    expect(useTrackFileStore.getState().revision).toBeGreaterThan(before);
  });
});

describe('fullResolutionTrail', () => {
  it('is null without a cached file unless asked to fetch one', async () => {
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
    const { phone } = trails();
    expect(await fullResolutionTrail('alpha', phone)).toBeNull();
    expect(mockDownload).not.toHaveBeenCalled();

    const full = await fullResolutionTrail('alpha', phone, { downloadWithinMs: 1000 });
    expect(full?.track.points).toHaveLength(5);
    expect(full?.track.displayPoints).toBe(phone.track.displayPoints);
    expect(phone.track.points).toHaveLength(2);
  });

  it('builds once per trail object, and again for another', async () => {
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
    await downloadTrackFile('alpha');
    const { phone } = trails();
    const first = await fullResolutionTrail('alpha', phone);
    expect(await fullResolutionTrail('alpha', phone)).toBe(first);
    const again = await fullResolutionTrail('alpha', trails().phone);
    expect(again).not.toBe(first);
    expect(again?.track.points).toHaveLength(5);
  });

  it('gives up on a slow download on time, and has it for the next export', async () => {
    jest.useFakeTimers();
    try {
      bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
      const { phone } = trails();
      let open!: () => void;
      mockGate = new Promise((resolve) => (open = resolve));

      const waiting = fullResolutionTrail('alpha', phone, { downloadWithinMs: 8000 });
      await jest.advanceTimersByTimeAsync(8000);
      expect(await waiting).toBeNull();

      open();
      await jest.advanceTimersByTimeAsync(0);
      expect(trackFileStatus('alpha').state).toBe('cached');
      expect((await fullResolutionTrail('alpha', phone))?.track.points).toHaveLength(5);
    } finally {
      jest.useRealTimers();
    }
  });

  it('is null, not an error, when the download fails or the build cannot fetch', async () => {
    const track = publishTrack('alpha');
    bundle('alpha', TRAIL_MD5, track);
    delete mockRemote[`${mockBaseUrl}/${track.key}`];
    expect(
      await fullResolutionTrail('alpha', trails().phone, { downloadWithinMs: 1000 }),
    ).toBeNull();
    mockBaseUrl = '';
    expect(
      await fullResolutionTrail('alpha', trails().phone, { downloadWithinMs: 1000 }),
    ).toBeNull();
  });

  it('is null when the cached track does not fit the trail it is laid over', async () => {
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
    await downloadTrackFile('alpha');
    const { phone } = trails();
    const fewer = { ...phone, waypoints: [] } as TrailJson;
    expect(await fullResolutionTrail('alpha', fewer)).toBeNull();
    expect(await fullResolutionTrail('u_abc', phone)).toBeNull();
  });

  it('forgets the built trail when the file is deleted', async () => {
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
    await downloadTrackFile('alpha');
    const { phone } = trails();
    expect(await fullResolutionTrail('alpha', phone)).not.toBeNull();
    deleteTrackFile('alpha');
    expect(await fullResolutionTrail('alpha', phone)).toBeNull();
  });
});

describe("a trail with the hiker's own waypoints placed in it", () => {
  const mine: UserWaypoint = {
    id: 'uw_spring',
    trailId: 'alpha',
    name: 'Spring',
    type: 'water',
    lat: -35.004,
    lon: 138.5,
    description: '',
    visibility: 'private',
    mine: true,
    authorName: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };

  it('still gets its full track, with the placed waypoint kept', async () => {
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
    await downloadTrackFile('alpha');
    const placed = placeUserWaypoints(trails().phone, [mine]);
    expect(placed.waypoints.map((wp) => wp.id)).toEqual(['uw_spring', 'w_1']);

    const full = await fullResolutionTrail('alpha', placed);

    expect(full?.track.points).toHaveLength(5);
    expect(full?.waypoints.map((wp) => wp.id)).toEqual(['uw_spring', 'w_1']);
    const [spring, end] = full!.waypoints as unknown as {
      trackIndex: number;
      totalDistance: number;
    }[];
    // The curated waypoint is on the vertex the build put it on; the hiker's is
    // on the full-resolution vertex at its km, which the thinned track lacked.
    expect(end.trackIndex).toBe(4);
    expect(spring.trackIndex).toBe(1);
    expect(full!.track.points[1].dist).toBeCloseTo(spring.totalDistance, 1);
  });

  it('parses the file once however often an export that cannot use it is pressed', async () => {
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
    await downloadTrackFile('alpha');
    mockTextReads = 0;
    // A trail the file does not fit (its curated waypoint is gone).
    const unfit = { ...trails().phone, waypoints: [] } as TrailJson;
    expect(await fullResolutionTrail('alpha', unfit)).toBeNull();
    expect(await fullResolutionTrail('alpha', unfit)).toBeNull();
    expect(await fullResolutionTrail('alpha', trails().phone)).not.toBeNull();
    expect(mockTextReads).toBe(1);
    // A new file is read afresh.
    install('alpha', NEWER_TRAIL_MD5, publishTrack('alpha', 7));
    await downloadTrackFile('alpha');
    expect((await readTrackFile('alpha'))?.points).toHaveLength(28);
    expect(mockTextReads).toBe(3);
  });
});

describe('an open guide still showing the copy before an update', () => {
  it("lays that copy's cached track over it, never the new copy's", async () => {
    const old = publishTrack('alpha', 5);
    bundle('alpha', TRAIL_MD5, old);
    await downloadTrackFile('alpha');
    // The update lands while the guide is open.
    const next = publishTrack('alpha', 7);
    install('alpha', NEWER_TRAIL_MD5, next);

    const shown = await fullResolutionTrail('alpha', trails(5).phone, { trailMd5: TRAIL_MD5 });
    expect(shown?.track.points).toHaveLength(5);

    // Once the new copy's track is fetched the old file goes; the guide still
    // open on the old copy then has none, rather than the new copy's.
    await downloadTrackFile('alpha');
    expect(trackFilesOnDisk()).toEqual([`${ROOT}/${next.key}`]);
    expect(await fullResolutionTrail('alpha', trails(5).phone, { trailMd5: TRAIL_MD5 })).toBeNull();
    const reloaded = await fullResolutionTrail('alpha', trails(7).phone);
    expect(reloaded?.track.points).toHaveLength(7);
  });

  it("fetches the shown copy's track, not the installed one's, when asked to download", async () => {
    const old = publishTrack('alpha', 5);
    bundle('alpha', TRAIL_MD5, old);
    install('alpha', NEWER_TRAIL_MD5, publishTrack('alpha', 7));
    const shown = await fullResolutionTrail('alpha', trails(5).phone, {
      trailMd5: TRAIL_MD5,
      downloadWithinMs: 1000,
    });
    expect(shown?.track.points).toHaveLength(5);
    expect(mockDownload.mock.calls.map((call) => call[0])).toEqual([`${mockBaseUrl}/${old.key}`]);
  });

  it('is null, with nothing fetched, for a shown copy the phone has no record of', async () => {
    bundle('alpha', TRAIL_MD5, publishTrack('alpha', 5));
    install('alpha', NEWER_TRAIL_MD5, publishTrack('alpha', 7));
    const shown = await fullResolutionTrail('alpha', trails(5).phone, {
      trailMd5: 'c'.repeat(32),
      downloadWithinMs: 1000,
    });
    expect(shown).toBeNull();
    expect(mockDownload).not.toHaveBeenCalled();
  });
});

describe('syncTrackFiles', () => {
  it('fetches the new track after a trail update, for a trail that had one cached', async () => {
    const old = publishTrack('alpha', 5);
    bundle('alpha', TRAIL_MD5, old);
    bundle('beta', TRAIL_MD5, publishTrack('beta', 5));
    await downloadTrackFile('alpha');
    mockDownload.mockClear();

    // Both trails update over the air; only alpha's track was on the phone.
    const next = publishTrack('alpha', 7);
    install('alpha', NEWER_TRAIL_MD5, next);
    install('beta', NEWER_TRAIL_MD5, publishTrack('beta', 7));
    expect(trackFileStatus('alpha').state).toBe('available');

    expect(await syncTrackFiles()).toEqual(['alpha']);

    expect(trackFilesOnDisk()).toEqual([`${ROOT}/${next.key}`]);
    expect(trackFileStatus('alpha').state).toBe('cached');
    expect(mockDownload).toHaveBeenCalledTimes(1);
  });

  it('fetches a track republished for an unchanged trail file', async () => {
    const old = publishTrack('alpha', 5);
    bundle('alpha', TRAIL_MD5, old);
    await downloadTrackFile('alpha');
    // Only the track moved: the catalog lists the same trail md5 under a new
    // track key, and the old key is on its way out of the bucket.
    const next = publishTrack('alpha', 7);
    delete mockRemote[`${mockBaseUrl}/${old.key}`];
    mockCatalog.alpha = catalogEntryFor('alpha', TRAIL_MD5, next);

    expect(await syncTrackFiles()).toEqual(['alpha']);
    expect(trackFilesOnDisk()).toEqual([`${ROOT}/${next.key}`]);
  });

  it('leaves a track alone when the update changed only the trail file', async () => {
    const track = publishTrack('alpha');
    bundle('alpha', TRAIL_MD5, track);
    await downloadTrackFile('alpha');
    mockDownload.mockClear();
    install('alpha', NEWER_TRAIL_MD5, track);

    expect(await syncTrackFiles()).toEqual([]);
    expect(mockDownload).not.toHaveBeenCalled();
    expect(trackFilesOnDisk()).toEqual([`${ROOT}/${track.key}`]);
  });

  it('keeps the old file when the new one cannot be fetched, and does not throw', async () => {
    const old = publishTrack('alpha', 5);
    bundle('alpha', TRAIL_MD5, old);
    await downloadTrackFile('alpha');
    const next = publishTrack('alpha', 7);
    delete mockRemote[`${mockBaseUrl}/${next.key}`];
    install('alpha', NEWER_TRAIL_MD5, next);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await syncTrackFiles()).toEqual([]);
    expect(trackFilesOnDisk()).toEqual([`${ROOT}/${old.key}`]);
    // The next pass tries again.
    mockRemote[`${mockBaseUrl}/${next.key}`] = JSON.stringify(
      buildTrackFile('alpha', trails(7).built),
    );
    expect(await syncTrackFiles()).toEqual(['alpha']);
    warn.mockRestore();
  });

  it('keeps the only cached track while the installed copy has none, and fetches when the publish catches up', async () => {
    // The hiker downloaded copy A's track in town.
    const old = publishTrack('alpha', 5);
    bundle('alpha', TRAIL_MD5, old);
    mockCatalog.alpha = catalogEntryFor('alpha', TRAIL_MD5, old, '2026-11-01T00:00:00.000Z');
    await downloadTrackFile('alpha');
    resetTrackFilesForTests();

    // An app update bundles copy B, built after the last publish: no track for it yet.
    const next = publishTrack('alpha', 7);
    bundle('alpha', NEWER_TRAIL_MD5, next, '2026-12-10T00:00:00.000Z');
    expect(trackFileStatus('alpha')).toEqual({ state: 'unavailable', reason: 'no-track' });

    expect(await syncTrackFiles()).toEqual([]);
    // Nothing to replace it with: the file and the hiker's intent both stay.
    expect(trackFilesOnDisk()).toEqual([`${ROOT}/${old.key}`]);
    expect(trackFileOnDisk('alpha')).toBe(true);
    expect(isTrackFileWanted('alpha')).toBe(true);
    expect(mockDownload).toHaveBeenCalledTimes(1);

    // The publish lands.
    mockCatalog.alpha = catalogEntryFor('alpha', NEWER_TRAIL_MD5, next, '2026-12-10T00:00:00.000Z');
    expect(trackFileStatus('alpha').state).toBe('available');
    expect(await syncTrackFiles()).toEqual(['alpha']);
    expect(trackFilesOnDisk()).toEqual([`${ROOT}/${next.key}`]);
    expect(trackFileStatus('alpha').state).toBe('cached');
  });

  it('fetches a track that was wanted before there was one to fetch, across a restart', async () => {
    // Offline Maps' Download on a build that is ahead of the publish.
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'), '2026-12-10T00:00:00.000Z');
    mockCatalogFetched = true;
    expect(trackFileStatus('alpha').state).toBe('unavailable');
    wantTrackFile('alpha');
    expect(wantedOnDisk()).toEqual(['alpha']);
    expect(await syncTrackFiles()).toEqual([]);

    // The app restarts: only the disk remembers.
    resetTrackFilesForTests();
    mockCatalog.alpha = catalogEntryFor('alpha', TRAIL_MD5, publishTrack('alpha'));
    expect(await syncTrackFiles()).toEqual(['alpha']);
    expect(trackFileStatus('alpha').state).toBe('cached');
  });

  it('records an export that asked for the track, and nothing for an import', async () => {
    bundle('alpha', TRAIL_MD5);
    expect(await fullResolutionTrail('alpha', trails().phone)).toBeNull();
    expect(isTrackFileWanted('alpha')).toBe(false);
    expect(await fullResolutionTrail('alpha', trails().phone, { downloadWithinMs: 10 })).toBeNull();
    expect(wantedOnDisk()).toEqual(['alpha']);
    wantTrackFile('u_abc');
    expect(wantedOnDisk()).toEqual(['alpha']);
  });

  it('forgets the trail on Delete: nothing is fetched for it again', async () => {
    const track = publishTrack('alpha', 5);
    bundle('alpha', TRAIL_MD5, track);
    await downloadTrackFile('alpha');
    expect(wantedOnDisk()).toEqual(['alpha']);

    deleteTrackFile('alpha');
    expect(wantedOnDisk()).toEqual([]);
    expect(trackFileOnDisk('alpha')).toBe(false);
    mockDownload.mockClear();
    install('alpha', NEWER_TRAIL_MD5, publishTrack('alpha', 7));
    expect(await syncTrackFiles()).toEqual([]);
    expect(mockDownload).not.toHaveBeenCalled();
  });

  it('takes a file found on the phone with no record as wanted', async () => {
    const old = publishTrack('alpha', 5);
    bundle('alpha', TRAIL_MD5, old);
    await downloadTrackFile('alpha');
    delete mockFiles[`${ROOT}/wanted.json`];
    resetTrackFilesForTests();

    expect(await syncTrackFiles()).toEqual([]);
    expect(wantedOnDisk()).toEqual(['alpha']);
  });

  it("reports a trail only when the installed copy's own track was fetched", async () => {
    const old = publishTrack('alpha', 5);
    const next = publishTrack('alpha', 7);
    bundle('alpha', TRAIL_MD5, old);
    install('alpha', NEWER_TRAIL_MD5, next);
    wantTrackFile('alpha');
    // An open guide's export is fetching the older copy's track.
    let open!: () => void;
    mockGate = new Promise((resolve) => (open = resolve));
    const exporting = downloadTrackFile('alpha', TRAIL_MD5);

    const syncing = syncTrackFiles();
    open();
    mockGate = null;
    await exporting;
    // It waited on that download, which was not for the installed copy.
    expect(await syncing).toEqual([]);
    expect(trackFilesOnDisk()).toEqual([`${ROOT}/${old.key}`]);

    expect(await syncTrackFiles()).toEqual(['alpha']);
    expect(trackFilesOnDisk()).toEqual([`${ROOT}/${next.key}`]);
  });
});

describe('resolveFullResolutionTrail', () => {
  it('says why there is no full track, as things stood when it was asked', async () => {
    const { phone } = trails();
    const why = async (id: string, options?: Parameters<typeof resolveFullResolutionTrail>[2]) =>
      (await resolveFullResolutionTrail(id, phone, options)).miss;

    expect(await why('u_abc')).toBe('import');
    bundle('alpha', TRAIL_MD5);
    expect(await why('alpha')).toBe('no-track');

    const track = publishTrack('alpha');
    bundle('alpha', TRAIL_MD5, track);
    expect(await why('alpha')).toBe('not-downloaded');
    mockBaseUrl = '';
    expect(await why('alpha', { downloadWithinMs: 10 })).toBe('no-data-url');
    mockBaseUrl = 'https://data.example.test/trails/v1';

    const body = mockRemote[`${mockBaseUrl}/${track.key}`];
    delete mockRemote[`${mockBaseUrl}/${track.key}`];
    expect(await why('alpha', { downloadWithinMs: 1000 })).toBe('download-failed');
    mockRemote[`${mockBaseUrl}/${track.key}`] = body;

    await downloadTrackFile('alpha');
    const unfit = { ...phone, waypoints: [] } as TrailJson;
    expect((await resolveFullResolutionTrail('alpha', unfit)).miss).toBe('mismatch');

    const hit = await resolveFullResolutionTrail('alpha', phone);
    expect(hit.miss).toBeNull();
    expect(hit.trail?.track.points).toHaveLength(5);
  });

  it('says a slow download was not in time, though the file lands a moment later', async () => {
    jest.useFakeTimers();
    try {
      bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
      const { phone } = trails();
      let open!: () => void;
      mockGate = new Promise((resolve) => (open = resolve));

      const waiting = resolveFullResolutionTrail('alpha', phone, { downloadWithinMs: 8000 });
      await jest.advanceTimersByTimeAsync(8000);
      const result = await waiting;

      // The share sheet is open; the download finishes behind it.
      open();
      await jest.advanceTimersByTimeAsync(0);
      expect(trackFileStatus('alpha').state).toBe('cached');
      // What the export was told does not change with it.
      expect(result).toEqual({ trail: null, miss: 'not-in-time' });
    } finally {
      jest.useRealTimers();
    }
  });
});
