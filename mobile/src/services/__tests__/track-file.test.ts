/**
 * The phone's full-resolution track files (`track-file`), through a fake disk
 * and a fake R2:
 *
 * - the file to use is the one recorded with the copy of the trail in use —
 *   the active download's, the bundled index's, or the last catalog's, each
 *   only when it describes that exact copy;
 * - a download lands whole or not at all (size, MD5 and shape checked before
 *   the rename), is single-flight, and replaces the version for an older copy;
 * - a cached file for another copy is never read;
 * - the full-resolution trail is built once per trail object, and an export
 *   that waits for a download gives up on time without cancelling it.
 */

import { createHash } from 'crypto';

import { buildTrackFile } from '@lib/track-file';
import { useTrackFileStore } from '../../state/track-file-store';
import type { TrailJson } from '../trail-assets';
import type { CatalogEntry, InstalledTrail, TrailVersionInfo } from '../trail-catalog';
import {
  deleteTrackFile,
  downloadTrackFile,
  fullResolutionTrail,
  readTrackFile,
  resetTrackFilesForTests,
  trackFileRef,
  trackFileStatus,
  TrackFileIntegrityError,
} from '../track-file';
import { File } from 'expo-file-system';

const mockFiles: Record<string, string> = {};
const mockDirs: Record<string, boolean> = {};
const mockRemote: Record<string, string> = {};
/** Downloads wait on this when set, so a test can hold one in flight. */
let mockGate: Promise<void> | null = null;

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

jest.mock('../trail-data-updates', () => ({
  trailDataBaseUrl: () => mockBaseUrl,
  activeDownload: (id: string) => mockActive[id] ?? null,
  bundledVersions: () => mockBundled,
  catalogEntry: (id: string) => mockCatalog[id] ?? null,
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
    { id: 'w_1', name: 'End', lat: -35, lon: 138.5, type: 'hut', trackIndex: count - 1 },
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

function bundle(id: string, trailMd5: string, track?: { trackMd5: string; trackBytes: number }) {
  mockBundled.set(id, {
    id,
    name: id,
    shortName: id,
    lengthKm: 2,
    updatedAt: '2026-11-01T00:00:00.000Z',
    md5: trailMd5,
    bytes: 100,
    ...(track ? { trackMd5: track.trackMd5, trackBytes: track.trackBytes } : {}),
  });
}

function catalogEntryFor(
  id: string,
  trailMd5: string,
  track?: { trackMd5: string; trackBytes: number },
): CatalogEntry {
  return {
    id,
    name: id,
    shortName: id,
    lengthKm: 2,
    updatedAt: '2026-12-01T00:00:00.000Z',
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
  mockGate = null;
  mockDownload.mockClear();
  resetTrackFilesForTests();
  useTrackFileStore.setState({ revision: 0, downloading: {} });
});

describe('trackFileRef', () => {
  it("is the bundled copy's track while the bundle is the copy in use", () => {
    const track = publishTrack('alpha');
    bundle('alpha', TRAIL_MD5, track);
    expect(trackFileRef('alpha')).toEqual({
      key: track.key,
      md5: track.trackMd5,
      bytes: track.trackBytes,
    });
  });

  it("is the active download's once one supersedes the bundle", () => {
    const old = publishTrack('alpha', 5);
    const next = publishTrack('alpha', 7);
    bundle('alpha', TRAIL_MD5, old);
    const entry = catalogEntryFor('alpha', NEWER_TRAIL_MD5, next);
    mockActive.alpha = { ...entry, file: entry.key };
    expect(trackFileRef('alpha')?.key).toBe(next.key);
  });

  it('falls back to the catalog for a download recorded before the app knew the fields', () => {
    const track = publishTrack('alpha');
    bundle('alpha', TRAIL_MD5);
    const bare = catalogEntryFor('alpha', NEWER_TRAIL_MD5);
    mockActive.alpha = { ...bare, file: bare.key };
    expect(trackFileRef('alpha')).toBeNull();
    mockCatalog.alpha = catalogEntryFor('alpha', NEWER_TRAIL_MD5, track);
    expect(trackFileRef('alpha')?.key).toBe(track.key);
  });

  it('never takes a track recorded for another copy of the trail', () => {
    // The catalog has moved on; the phone still reads its bundled copy, which has no record.
    bundle('alpha', TRAIL_MD5);
    mockCatalog.alpha = catalogEntryFor('alpha', NEWER_TRAIL_MD5, publishTrack('alpha'));
    expect(trackFileRef('alpha')).toBeNull();
    expect(trackFileStatus('alpha')).toEqual({ state: 'unavailable' });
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
    expect(Object.keys(mockFiles)).toEqual([`${ROOT}/${track.key}`]);
    expect(trackFileStatus('alpha')).toEqual({ state: 'cached', bytes: track.trackBytes });
    expect(useTrackFileStore.getState().revision).toBe(1);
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

    expect(Object.keys(mockFiles)).toEqual([]);
    expect(useTrackFileStore.getState().downloading).toEqual({});
  });

  it('rejects when the copy in use has no published track, or the build has no data URL', async () => {
    bundle('alpha', TRAIL_MD5);
    await expect(downloadTrackFile('alpha')).rejects.toThrow(/No full-resolution track/);
    bundle('alpha', TRAIL_MD5, publishTrack('alpha'));
    mockBaseUrl = '';
    expect(trackFileStatus('alpha')).toEqual({ state: 'unavailable' });
    await expect(downloadTrackFile('alpha')).rejects.toThrow(/not configured/);
  });

  it('replaces the version kept for an older copy of the trail, and no other trail', async () => {
    const old = publishTrack('alpha', 5);
    bundle('alpha', TRAIL_MD5, old);
    bundle('alpha2', TRAIL_MD5, publishTrack('alpha2'));
    await downloadTrackFile('alpha');
    await downloadTrackFile('alpha2');

    const next = publishTrack('alpha', 7);
    const entry = catalogEntryFor('alpha', NEWER_TRAIL_MD5, next);
    mockActive.alpha = { ...entry, file: entry.key };
    // The old file is for another copy: on disk, but not this trail's track any more.
    expect(trackFileStatus('alpha').state).toBe('available');
    expect(await readTrackFile('alpha')).toBeNull();

    await downloadTrackFile('alpha');
    expect(Object.keys(mockFiles).sort()).toEqual(
      [`${ROOT}/${next.key}`, `${ROOT}/${trackFileRef('alpha2')!.key}`].sort(),
    );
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
    expect(Object.keys(mockFiles)).toEqual([]);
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

    expect(Object.keys(mockFiles)).toEqual([`${ROOT}/${trackFileRef('beta')!.key}`]);
    expect(useTrackFileStore.getState().revision).toBe(before + 1);
    // Nothing to delete: no throw, no bump.
    deleteTrackFile('alpha');
    deleteTrackFile('u_abc');
    expect(useTrackFileStore.getState().revision).toBe(before + 1);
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
